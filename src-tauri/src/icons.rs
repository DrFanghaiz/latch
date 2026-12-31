//! Binary custom-protocol icon server (`latch-icon://`) replacing Base64 IPC icon blobs.
//!
//! Only serves specs explicitly registered by the backend, scopes URLs to a per-process boot
//! nonce with `Cache-Control: no-store`, caps memory strictly, prevents stale in-flight refills
//! after cache clear, and flushes all PNG buffers when the main window is minimized or closed.

use super::AppState;
use das_core::crypto::random_hex;
use das_core::icon::extract_icon_png;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::http::{header, Request, Response, StatusCode};
use tauri::UriSchemeResponder;

const MAX_CACHE_BYTES: usize = 8 * 1024 * 1024;
const MAX_SINGLE_PNG_BYTES: usize = 1024 * 1024;
const MAX_REGISTERED_SPECS: usize = 2048;

#[derive(Default)]
struct IconCacheInner {
    spec_to_id: HashMap<String, u64>,
    id_to_spec: HashMap<u64, String>,
    png_cache: HashMap<u64, Option<Vec<u8>>>,
    cached_bytes: usize,
    cache_gen: u64,
}

pub(super) struct IconRegistry {
    boot_nonce: Option<String>,
    next_id: AtomicU64,
    inner: Mutex<IconCacheInner>,
}

impl Default for IconRegistry {
    fn default() -> Self {
        // Fail closed if OS CSPRNG is unavailable rather than falling back to predictable values.
        let nonce = random_hex(16).ok();
        Self {
            boot_nonce: nonce,
            next_id: AtomicU64::new(1),
            inner: Mutex::new(IconCacheInner::default()),
        }
    }
}

impl IconRegistry {
    /// Registers up to `MAX_REGISTERED_SPECS` unique non-empty icon specs from `specs` and returns
    /// `(url_map, was_evicted)`.
    ///
    /// Termination guarantees against reset loops even for batches larger than `MAX_REGISTERED_SPECS`:
    /// 1. Each batch is capped upfront to its first `MAX_REGISTERED_SPECS` unique non-empty specs.
    /// 2. If the registry is partially populated (`0 < len < cap`) and a saturating batch arrives
    ///    (`unique_new >= cap`), existing entries stay valid and remaining slots are filled with
    ///    `evicted = false`, so an immediate post-reset rescan never triggers another reset.
    pub(super) fn register_specs(&self, specs: &[String]) -> (HashMap<String, String>, bool) {
        let Some(nonce) = self.boot_nonce.as_deref() else {
            return (HashMap::new(), false);
        };
        let mut inner = self.inner.lock().unwrap();

        // Cap this call to at most MAX_REGISTERED_SPECS unique non-empty specs upfront.
        let mut capped: Vec<&String> = Vec::with_capacity(specs.len().min(MAX_REGISTERED_SPECS));
        let mut seen_batch = std::collections::HashSet::new();
        for raw in specs {
            if raw.trim().is_empty() || !seen_batch.insert(raw.as_str()) {
                continue;
            }
            capped.push(raw);
            if capped.len() >= MAX_REGISTERED_SPECS {
                break;
            }
        }

        let unique_new_count = capped
            .iter()
            .filter(|raw| !inner.spec_to_id.contains_key(**raw))
            .count();

        let mut evicted = false;
        let would_overflow = inner.spec_to_id.len() + unique_new_count > MAX_REGISTERED_SPECS;
        if !inner.spec_to_id.is_empty()
            && would_overflow
            && (capped.len() < MAX_REGISTERED_SPECS
                || inner.spec_to_id.len() >= MAX_REGISTERED_SPECS)
        {
            inner.spec_to_id.clear();
            inner.id_to_spec.clear();
            inner.png_cache.clear();
            inner.cached_bytes = 0;
            inner.cache_gen = inner.cache_gen.wrapping_add(1);
            evicted = true;
        }

        let mut out = HashMap::with_capacity(capped.len());
        for raw in capped {
            let id = if let Some(&existing) = inner.spec_to_id.get(raw) {
                existing
            } else {
                if inner.spec_to_id.len() >= MAX_REGISTERED_SPECS {
                    continue;
                }
                let id = self.next_id.fetch_add(1, Ordering::Relaxed);
                inner.spec_to_id.insert(raw.clone(), id);
                inner.id_to_spec.insert(id, raw.clone());
                id
            };
            out.insert(
                raw.clone(),
                format!("http://latch-icon.localhost/i/{nonce}/{id}"),
            );
        }
        (out, evicted)
    }

    pub(super) fn resolve_png(&self, id: u64) -> Option<Vec<u8>> {
        let (spec, started_gen) = {
            let inner = self.inner.lock().unwrap();
            if let Some(cached) = inner.png_cache.get(&id) {
                return cached.clone();
            }
            (inner.id_to_spec.get(&id)?.clone(), inner.cache_gen)
        };

        // Extract outside the lock so multiple images decode concurrently.
        let bytes = extract_icon_png(&spec);

        let mut inner = self.inner.lock().unwrap();
        // Do not refill if cache was cleared/reset while extraction was in flight.
        if inner.cache_gen != started_gen {
            return bytes;
        }
        let add_len = bytes.as_ref().map_or(0, Vec::len);
        // Never cache oversized single assets; still serve them to the current request.
        if add_len > MAX_SINGLE_PNG_BYTES {
            return bytes;
        }
        let prev_len = inner
            .png_cache
            .get(&id)
            .and_then(|opt| opt.as_ref())
            .map_or(0, Vec::len);
        let projected = inner.cached_bytes.saturating_sub(prev_len) + add_len;
        if projected > MAX_CACHE_BYTES {
            inner.png_cache.clear();
            inner.cached_bytes = 0;
        } else {
            inner.cached_bytes = inner.cached_bytes.saturating_sub(prev_len);
        }
        inner.cached_bytes += add_len;
        inner.png_cache.insert(id, bytes.clone());
        bytes
    }

    fn icon_response(&self, id: u64) -> Response<Vec<u8>> {
        let response = Response::builder().header(header::CACHE_CONTROL, "no-store");
        match self.resolve_png(id) {
            Some(png) => response
                .header(header::CONTENT_TYPE, "image/png")
                .body(png)
                .unwrap(),
            None => {
                // Windows may retain an icon location after the app was removed.
                // AppIcon renders its generic glyph when a known entry has no image.
                let known = self.inner.lock().unwrap().id_to_spec.contains_key(&id);
                let status = if known {
                    StatusCode::NO_CONTENT
                } else {
                    StatusCode::NOT_FOUND
                };
                response.status(status).body(Vec::new()).unwrap()
            }
        }
    }

    /// Releases cached PNG buffers and invalidates in-flight cache fills while retaining the tiny
    /// ID <-> spec lookup tables so already-rendered URLs remain valid if the window resumes.
    pub(super) fn clear_png_cache(&self) {
        let mut inner = self.inner.lock().unwrap();
        inner.cache_gen = inner.cache_gen.wrapping_add(1);
        inner.png_cache.clear();
        inner.png_cache.shrink_to_fit();
        inner.cached_bytes = 0;
    }

    pub(super) fn parse_request_id(&self, path: &str) -> Option<u64> {
        let nonce = self.boot_nonce.as_deref()?;
        parse_icon_request_id(path, nonce)
    }
}

pub(super) fn parse_icon_request_id(path: &str, expected_nonce: &str) -> Option<u64> {
    let rest = path.strip_prefix("/i/")?;
    let (nonce, id_part) = rest.split_once('/')?;
    if nonce != expected_nonce || id_part.is_empty() || !id_part.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    id_part.parse::<u64>().ok().filter(|&id| id > 0)
}

pub(super) fn handle_icon_protocol(
    state: Arc<AppState>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let Some(id) = state.icons.parse_request_id(request.uri().path()) else {
        let resp = Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header(header::CACHE_CONTROL, "no-store")
            .body(Vec::new())
            .unwrap();
        responder.respond(resp);
        return;
    };

    tauri::async_runtime::spawn_blocking(move || {
        responder.respond(state.icons.icon_response(id));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn icon_registry_assigns_nonce_scoped_urls_and_clears_bytes_cleanly() {
        let reg = IconRegistry::default();
        let specs = vec![
            r"C:\Windows\System32\notepad.exe,0".to_string(),
            "".to_string(),
            r"C:\Windows\System32\notepad.exe,0".to_string(),
        ];
        let (urls, evicted) = reg.register_specs(&specs);
        assert!(!evicted);
        assert_eq!(urls.len(), 1);
        let nonce = reg.boot_nonce.as_deref().expect("CSPRNG nonce present");
        assert_eq!(nonce.len(), 32);
        let url = &urls[r"C:\Windows\System32\notepad.exe,0"];
        let prefix = format!("http://latch-icon.localhost/i/{nonce}/");
        assert!(url.starts_with(&prefix));

        let path = url.strip_prefix("http://latch-icon.localhost").unwrap();
        let id = reg.parse_request_id(path).expect("valid nonce & id");
        let png = reg.resolve_png(id).expect("extract notepad icon");
        assert!(png.starts_with(&[0x89, b'P', b'N', b'G']));
        assert!(reg.inner.lock().unwrap().cached_bytes > 0);

        let gen_before = reg.inner.lock().unwrap().cache_gen;
        reg.clear_png_cache();
        assert_eq!(reg.inner.lock().unwrap().cached_bytes, 0);
        assert_ne!(reg.inner.lock().unwrap().cache_gen, gen_before);
        // Spec ID remains valid after clearing PNG buffers.
        assert!(reg.resolve_png(id).is_some());

        // Oversized single batch + repeated rescans + post-eviction recovery MUST terminate
        // without ping-pong reset loops.
        let fresh = IconRegistry::default();
        let oversized: Vec<String> = (0..MAX_REGISTERED_SPECS + 5)
            .map(|i| format!(r"C:\Apps\Tool{i}.exe,0"))
            .collect();
        let (urls1, evicted1) = fresh.register_specs(&oversized);
        assert!(!evicted1);
        assert_eq!(urls1.len(), MAX_REGISTERED_SPECS);

        // Repeating the exact same oversized batch must NOT trigger eviction.
        let (urls2, evicted2) = fresh.register_specs(&oversized);
        assert!(!evicted2);
        assert_eq!(urls2.len(), MAX_REGISTERED_SPECS);

        // A small secondary batch on the full registry triggers ONE eviction...
        let extra: Vec<String> = (0..5).map(|i| format!(r"C:\Extra\App{i}.exe,0")).collect();
        let (extra_urls, evicted_extra) = fresh.register_specs(&extra);
        assert!(evicted_extra);
        assert_eq!(extra_urls.len(), 5);

        // ...and the subsequent full workspace rescan fills the remaining slots WITHOUT evicting
        // the 5 entries or triggering another reset event!
        let (urls3, evicted3) = fresh.register_specs(&oversized);
        assert!(!evicted3);
        assert_eq!(urls3.len(), MAX_REGISTERED_SPECS - 5);

        // Partial overlap case: registry has 5 entries (1 overlapping `Tool0` + 4 distinct);
        // receiving a saturating 2053-spec batch MUST NOT evict or emit a reset event.
        let partial = IconRegistry::default();
        let seed: Vec<String> = vec![
            r"C:\Apps\Tool0.exe,0".into(),
            r"C:\Other\A.exe,0".into(),
            r"C:\Other\B.exe,0".into(),
            r"C:\Other\C.exe,0".into(),
            r"C:\Other\D.exe,0".into(),
        ];
        let (_, ev_seed) = partial.register_specs(&seed);
        assert!(!ev_seed);
        let (urls_partial, ev_partial) = partial.register_specs(&oversized);
        assert!(!ev_partial);
        assert_eq!(urls_partial.len(), MAX_REGISTERED_SPECS - 4);
    }

    #[test]
    fn missing_icon_resource_is_distinct_from_an_unknown_id() {
        let registry = IconRegistry::default();
        let path = std::env::temp_dir().join("latch-missing-icon-fixture.exe");
        assert!(!path.exists());
        let (urls, _) = registry.register_specs(&[path.to_string_lossy().into_owned()]);
        let url = urls.values().next().unwrap();
        let id = registry
            .parse_request_id(url.strip_prefix("http://latch-icon.localhost").unwrap())
            .unwrap();
        let missing = registry.icon_response(id);
        assert_eq!(missing.status(), StatusCode::NO_CONTENT);
        assert!(missing.body().is_empty());
        assert_eq!(missing.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(
            registry.icon_response(id + 1).status(),
            StatusCode::NOT_FOUND
        );
    }

    #[test]
    fn icon_request_id_parser_rejects_wrong_nonce_and_traversal_paths() {
        assert_eq!(parse_icon_request_id("/i/abc-1/1", "abc-1"), Some(1));
        assert_eq!(parse_icon_request_id("/i/abc-1/42", "abc-1"), Some(42));
        assert_eq!(parse_icon_request_id("/i/wrong/1", "abc-1"), None);
        assert_eq!(parse_icon_request_id("/i/abc-1/0", "abc-1"), None);
        assert_eq!(parse_icon_request_id("/i/abc-1/1/../../etc", "abc-1"), None);
        assert_eq!(parse_icon_request_id("/other/abc-1/1", "abc-1"), None);
        assert_eq!(parse_icon_request_id("/i/abc-1/abc", "abc-1"), None);
    }
}
