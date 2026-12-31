//! Classic Windows 8/10/11 `UserChoice` (HashVersion = 0) hash implementation.

use crate::crypto::{base64_no_crlf, md5_words};
use windows::Win32::Foundation::{FILETIME, SYSTEMTIME};
use windows::Win32::System::Time::{FileTimeToSystemTime, SystemTimeToFileTime};

pub const USER_EXPERIENCE_V0: &str =
    "User Choice set via Windows User Experience {D18B6DD5-6124-4341-9318-804003BAFA0B}";

/// V0 timestamps truncate `wSecond` and `wMilliseconds` to 0 (minute precision).
pub fn format_timestamp_v0(ft: FILETIME) -> Result<String, String> {
    unsafe {
        let mut st = SYSTEMTIME::default();
        FileTimeToSystemTime(&ft, &mut st)
            .map_err(|e| format!("FileTimeToSystemTime failed: {e}"))?;
        st.wSecond = 0;
        st.wMilliseconds = 0;
        let mut normalized = FILETIME::default();
        SystemTimeToFileTime(&st, &mut normalized)
            .map_err(|e| format!("SystemTimeToFileTime failed: {e}"))?;
        Ok(format!(
            "{:08x}{:08x}",
            normalized.dwHighDateTime, normalized.dwLowDateTime
        ))
    }
}

pub fn build_canonical_v0(assoc: &str, sid: &str, prog_id: &str, timestamp_hex: &str) -> String {
    format!("{assoc}{sid}{prog_id}{timestamp_hex}{USER_EXPERIENCE_V0}").to_lowercase()
}

pub fn compute_hash_v0(canonical_lower: &str) -> Result<String, String> {
    let lowered = canonical_lower.to_lowercase();
    let utf16: Vec<u16> = lowered
        .encode_utf16()
        .chain(std::iter::once(0u16))
        .collect();
    let bytes: Vec<u8> = utf16.iter().flat_map(|w| w.to_le_bytes()).collect();

    let md5 = md5_words(&bytes)?;
    let byte_len = bytes.len();
    let dword_len = byte_len >> 2;
    let mix_count = if (byte_len & 4) == 0 {
        dword_len
    } else {
        dword_len.saturating_sub(1)
    };

    if mix_count < 2 {
        return Err("Canonical string too short for V0 hash".into());
    }

    let mut dwords = vec![0u32; (bytes.len() + 3) / 4];
    for (i, chunk) in bytes.chunks(4).enumerate() {
        let mut b = [0u8; 4];
        b[..chunk.len()].copy_from_slice(chunk);
        dwords[i] = u32::from_le_bytes(b);
    }

    let loops = mix_count / 2;

    // Pass 1
    let md5_1 = (md5[0] | 1).wrapping_add(0x69FB_0000);
    let md5_2 = (md5[1] | 1).wrapping_add(0x13DB_0000);
    let mut out_hash_1 = 0u32;
    let mut out_hash_2 = 0u32;
    let mut cache = 0u32;
    for i in 0..loops {
        let d0 = dwords[i * 2];
        let d1 = dwords[i * 2 + 1];

        let r0 = d0.wrapping_add(out_hash_1);
        let r2_0 = r0
            .wrapping_mul(md5_1)
            .wrapping_sub(0x10FA_9605u32.wrapping_mul(r0 >> 16));
        let r2_1 = 0x79F8_A395u32
            .wrapping_mul(r2_0)
            .wrapping_add(0x689B_6B9Fu32.wrapping_mul(r2_0 >> 16));
        let r3 = 0xEA97_0001u32
            .wrapping_mul(r2_1)
            .wrapping_sub(0x3C10_1569u32.wrapping_mul(r2_1 >> 16));
        let r4 = r3.wrapping_add(d1);
        let r5 = cache.wrapping_add(r3);
        let r6_0 = r4
            .wrapping_mul(md5_2)
            .wrapping_sub(0x3CE8_EC25u32.wrapping_mul(r4 >> 16));
        let r6_1 = 0x59C3_AF2Du32
            .wrapping_mul(r6_0)
            .wrapping_sub(0x2232_E0F1u32.wrapping_mul(r6_0 >> 16));
        out_hash_1 = 0x1EC9_0001u32
            .wrapping_mul(r6_1)
            .wrapping_add(0x35BD_1EC9u32.wrapping_mul(r6_1 >> 16));
        out_hash_2 = r5.wrapping_add(out_hash_1);
        cache = out_hash_2;
    }
    let h0 = out_hash_1;
    let h1 = out_hash_2;

    // Pass 2
    let md5_1 = md5[0] | 1;
    let md5_2 = md5[1] | 1;
    let mut out_hash_1 = 0u32;
    let mut out_hash_2 = 0u32;
    let mut cache = 0u32;
    for i in 0..loops {
        let d0 = dwords[i * 2];
        let d1 = dwords[i * 2 + 1];

        let r0 = d0.wrapping_add(out_hash_1);
        let r1_0 = r0.wrapping_mul(md5_1);
        let r1_1 = 0xB111_0000u32
            .wrapping_mul(r1_0)
            .wrapping_sub(0x3067_4EEFu32.wrapping_mul(r1_0 >> 16));
        let r2_0 = 0x5B9F_0000u32
            .wrapping_mul(r1_1)
            .wrapping_sub(0x78F7_A461u32.wrapping_mul(r1_1 >> 16));
        let r2_1 = 0x12CE_B96Du32
            .wrapping_mul(r2_0 >> 16)
            .wrapping_sub(0x4693_0000u32.wrapping_mul(r2_0));
        let r3 = 0x1D83_0000u32
            .wrapping_mul(r2_1)
            .wrapping_add(0x257E_1D83u32.wrapping_mul(r2_1 >> 16));
        let r4_0 = md5_2.wrapping_mul(r3.wrapping_add(d1));
        let r4_1 = 0x16F5_0000u32
            .wrapping_mul(r4_0)
            .wrapping_sub(0x5D8B_E90Bu32.wrapping_mul(r4_0 >> 16));
        let r5_0 = 0x96FF_0000u32
            .wrapping_mul(r4_1)
            .wrapping_sub(0x2C7C_6901u32.wrapping_mul(r4_1 >> 16));
        let r5_1 = 0x2B89_0000u32
            .wrapping_mul(r5_0)
            .wrapping_add(0x7C93_2B89u32.wrapping_mul(r5_0 >> 16));
        out_hash_1 = 0x9F69_0000u32
            .wrapping_mul(r5_1)
            .wrapping_sub(0x405B_6097u32.wrapping_mul(r5_1 >> 16));
        out_hash_2 = out_hash_1.wrapping_add(cache).wrapping_add(r3);
        cache = out_hash_2;
    }
    let h2 = out_hash_1;
    let h3 = out_hash_2;

    let mut final8 = [0u8; 8];
    final8[0..4].copy_from_slice(&(h2 ^ h0).to_le_bytes());
    final8[4..8].copy_from_slice(&(h3 ^ h1).to_le_bytes());
    base64_no_crlf(&final8)
}
