//! Windows 11 `UserChoiceLatest` (HashVersion = 1) hash implementation.
//!
//! Algorithm reference: `cssxn/UserChoiceLatestHash` (MIT License, Copyright (c) 2026 cssxn).

use crate::crypto::{base64_no_crlf, md5_words};
use crate::hash_v1_tables as tables;
use windows::Win32::Foundation::{FILETIME, SYSTEMTIME};
use windows::Win32::System::Time::{FileTimeToSystemTime, SystemTimeToFileTime};

const K_REPEAT_SENTINEL: u64 = 0xFBFF_FFFF_FFFF_FFFF;
const K_REPEAT_TOKEN_A: u64 = 0xFE00_0000_0000_0000;
const K_REPEAT_TOKEN_B: u64 = 0xFE00_8000_0000_0000;
const K_REPEAT_TOKEN_C: u64 = 0xFF00_0000_0000_0000;
const K_REPEAT_TOKEN_D: u64 = 0xFE00_7DFF_FFFF_FFFF;
const K_REPEAT_TOKEN_E: u64 = 0xFE00_801F_7FFF_FFFF;
const K_SEEN_MODULO: u64 = 0x2803;

pub const SALT_3822: &str =
    "Copyright (C) Microsoft. All rights reserved {3822B7CA-C2F4-4889-B8CC-4CE39A8FB81C}";
pub const SALT_D185: &str =
    "Copyright (C) Microsoft. All rights reserved {D185E0A1-E265-4724-AA21-3A17B038D72E}";
pub const SALT_97B6: &str =
    "Copyright (C) Microsoft. All rights reserved {97B6BCF4-C367-4577-95BE-73BD3053A5E0}";

#[derive(Debug, Clone, Copy)]
pub struct WorkingSeeds {
    pub a: [u32; 4],
    pub b: [u32; 4],
}

impl Default for WorkingSeeds {
    fn default() -> Self {
        Self {
            a: [0x69FB_0000, 0x79F8_A395, 0x3CE8_EC25, 0x10FA_9605],
            b: [0x12CE_B96D, 0x2B89_0000, 0x5B9F_0000, 0x2C7C_6901],
        }
    }
}

/// V1 timestamps normalize `FILETIME -> SYSTEMTIME -> FILETIME` WITHOUT zeroing seconds/millis.
pub fn format_timestamp_v1(ft: FILETIME) -> Result<String, String> {
    unsafe {
        let mut st = SYSTEMTIME::default();
        FileTimeToSystemTime(&ft, &mut st)
            .map_err(|e| format!("FileTimeToSystemTime failed: {e}"))?;
        let mut normalized = FILETIME::default();
        SystemTimeToFileTime(&st, &mut normalized)
            .map_err(|e| format!("SystemTimeToFileTime failed: {e}"))?;
        Ok(format!(
            "{:08x}{:08x}",
            normalized.dwHighDateTime, normalized.dwLowDateTime
        ))
    }
}

pub fn mod_class_from_machine_id(machine_id_trimmed: &str) -> Result<u8, String> {
    let last = machine_id_trimmed
        .encode_utf16()
        .last()
        .ok_or_else(|| "Empty MachineID".to_string())?;
    Ok((last % 3) as u8)
}

pub fn primary_salt_for_class(mod_class: u8) -> &'static str {
    match mod_class {
        0 => SALT_3822,
        1 => SALT_D185,
        _ => SALT_97B6,
    }
}

pub fn build_canonical_v1(
    assoc: &str,
    sid: &str,
    prog_id: &str,
    machine_id_trimmed: &str,
    timestamp_hex: &str,
    mod_class: u8,
) -> String {
    let salt = primary_salt_for_class(mod_class);
    match mod_class {
        0 => format!("{salt}{assoc}{timestamp_hex}{machine_id_trimmed}{prog_id}{sid}"),
        1 => format!("{salt}{timestamp_hex}{assoc}{sid}{machine_id_trimmed}{prog_id}"),
        _ => format!("{sid}{timestamp_hex}{salt}{assoc}{machine_id_trimmed}{prog_id}"),
    }
}

struct EncoderState {
    entries: Vec<u64>,
    seen: [u64; 161],
    count: u64,
    last: u64,
    repeat: u32,
    total_units: u32,
}

impl EncoderState {
    fn new() -> Self {
        let mut entries = vec![0u64; 4096];
        entries[0] = 0;
        Self {
            entries,
            seen: [0u64; 161],
            count: 1,
            last: K_REPEAT_SENTINEL,
            repeat: 0,
            total_units: 0,
        }
    }

    fn hash_index(value: u64) -> usize {
        (value % K_SEEN_MODULO) as usize
    }

    fn test_seen(&self, value: u64) -> bool {
        let idx = Self::hash_index(value);
        (self.seen[idx >> 6] & (1u64 << (idx & 63))) != 0
    }

    fn mark_seen(&mut self, value: u64) {
        let idx = Self::hash_index(value);
        self.seen[idx >> 6] |= 1u64 << (idx & 63);
    }

    fn push_entry(&mut self, value: u64) {
        let c = self.count as usize;
        if c >= self.entries.len() {
            self.entries.resize(self.entries.len() + 1024, 0);
        }
        self.entries[c] = value;
        self.count += 1;
    }

    fn find_previous(&self, value: u64) -> Option<u64> {
        if !self.test_seen(value) || self.count == 0 {
            return None;
        }
        let start = if self.count > 0x400 {
            self.count - 0x400
        } else {
            0
        };
        let mut idx = self.count - 1;
        loop {
            if self.entries[idx as usize] == value {
                return Some(self.count - idx);
            }
            if idx == start {
                break;
            }
            idx -= 1;
        }
        None
    }
}

fn class_from_word(ch: u16) -> u8 {
    let hi = (ch >> 8) as u8;
    if hi != 0 {
        tables::BYTE_CLASS_TABLE[hi as usize].wrapping_add(8)
    } else {
        tables::BYTE_CLASS_TABLE[(ch & 0x00FF) as usize]
    }
}

fn build_token(input: &[u16], cursor: usize) -> Option<(u64, u8, u8)> {
    if cursor >= input.len() {
        return None;
    }
    let remain = input.len() - cursor;
    let mut code = tables::TOKEN_REGION[class_from_word(input[cursor]) as usize + 256] as usize;
    let mut token_len = tables::TOKEN_REGION[code] as usize;
    if token_len > remain {
        return None;
    }

    let mut table_base = 168 * code;
    loop {
        if token_len == 0 {
            break;
        }
        let mut pos = 0usize;
        let mut ok = true;
        while pos < token_len {
            let bw = tables::TOKEN_BIT_WIDTH_TABLE[table_base + pos] as u32;
            if (input[cursor + pos] as u64) >= (1u64 << bw) {
                ok = false;
                break;
            }
            pos += 1;
        }
        if ok {
            break;
        }
        code += 1;
        table_base = 168 * code;
        token_len = tables::TOKEN_REGION[code] as usize;
        if token_len > remain {
            break;
        }
    }

    let mut token = ((code as u8) as u64) << 56;
    let mut shift = 56i32;
    for i in 0..(token_len as u8 as usize) {
        shift -= tables::TOKEN_BIT_WIDTH_TABLE[table_base + i] as i32;
        token |= (input[cursor + i] as u64) << shift;
    }
    Some((token, code as u8, token_len as u8))
}

fn build_token_second_pass(input: &[u16], cursor: usize) -> Option<(u64, u8, u8)> {
    if cursor >= input.len() {
        return None;
    }
    let remain = input.len() - cursor;
    let mut code = tables::TOKEN_REGION[class_from_word(input[cursor]) as usize + 256] as usize;
    let mut token_len = tables::TOKEN_REGION[code] as usize;
    if token_len > remain {
        code = tables::FALLBACK_TOKEN_CODE_TABLE[remain] as usize;
        token_len = tables::TOKEN_REGION[code] as usize;
    }

    let mut table_base = 168 * code;
    'retry: loop {
        if token_len != 0 {
            for pos in 0..token_len {
                if cursor + pos >= input.len() {
                    break;
                }
                let bw = tables::TOKEN_BIT_WIDTH_TABLE[table_base + pos] as u32;
                if (input[cursor + pos] as u64) >= (1u64 << bw) {
                    code += 1;
                    table_base = 168 * code;
                    token_len = tables::TOKEN_REGION[code] as usize;
                    if token_len <= remain {
                        continue 'retry;
                    }
                    break;
                }
            }
        }
        break;
    }

    let mut token = ((code as u8) as u64) << 56;
    let mut shift = 56i32;
    for i in 0..(token_len as u8 as usize) {
        if cursor + i >= input.len() {
            break;
        }
        shift -= tables::TOKEN_BIT_WIDTH_TABLE[table_base + i] as i32;
        token |= (input[cursor + i] as u64) << shift;
    }
    Some((token, code as u8, token_len as u8))
}

fn emit_first_pass(
    state: &mut EncoderState,
    input: &[u16],
    cursor: &mut usize,
    token: u64,
    token_kind: u8,
) {
    if token == state.last && state.repeat < 0xFF {
        state.repeat += 1;
        return;
    }

    if state.repeat != 0 {
        if let Some(distance) = state.find_previous(state.last) {
            let rep_minus_one = state.repeat - 1;
            let entry = if distance >= 0x800 {
                let packed =
                    (token >> 17) | ((rep_minus_one as u64) << 48) | K_REPEAT_TOKEN_A;
                state.mark_seen(packed);
                state.push_entry(packed);
                state.last
            } else {
                let d16 = (distance as u16).wrapping_sub(1) & 0x03FF;
                (token >> 27)
                    | (((d16 as u64) | ((rep_minus_one as u64) << 11)) << 37)
                    | K_REPEAT_TOKEN_B
            };
            state.mark_seen(entry);
            state.push_entry(entry);
            state.last = K_REPEAT_SENTINEL;
            state.repeat = 0;
            let rewind = if distance >= 0x800 {
                tables::LONG_REWIND_TABLE[token_kind as usize] as usize
            } else {
                tables::SHORT_REWIND_TABLE[token_kind as usize] as usize
            };
            *cursor = cursor.saturating_sub(rewind);
            return;
        }
    } else if let Some(distance) = state.find_previous(token) {
        if *cursor < input.len() {
            let next_kind =
                tables::TOKEN_REGION[class_from_word(input[*cursor]) as usize + 256] as usize;
            let entry = if distance >= 0x800 {
                token
            } else {
                (token >> 18) | ((distance - 1) << 46) | K_REPEAT_TOKEN_C
            };
            state.mark_seen(entry);
            state.push_entry(entry);
            if distance < 0x800 {
                let rewind = tables::SHORT_REWIND_TABLE[next_kind + 256] as usize;
                *cursor = cursor.saturating_sub(rewind);
            }
            state.last = token;
            return;
        }
    }

    state.mark_seen(token);
    state.push_entry(token);
    state.last = token;
}

fn emit_second_pass(
    state: &mut EncoderState,
    cursor: &mut usize,
    token: u64,
    token_kind: u8,
) {
    if token == state.last && state.repeat < 0xFF {
        state.repeat += 1;
        return;
    }

    if state.repeat != 0 {
        if let Some(distance) = state.find_previous(state.last) {
            let rep_minus_one = state.repeat - 1;
            let entry = if distance >= 0x800 {
                let packed =
                    (token >> 17) | ((rep_minus_one as u64) << 48) | K_REPEAT_TOKEN_A;
                state.mark_seen(packed);
                state.push_entry(packed);
                state.last
            } else {
                let d16 = (distance as u16).wrapping_sub(1) & 0x03FF;
                (token >> 27)
                    | (((d16 as u64) | ((rep_minus_one as u64) << 11)) << 37)
                    | K_REPEAT_TOKEN_B
            };
            state.mark_seen(entry);
            state.push_entry(entry);
            state.last = K_REPEAT_SENTINEL;
            state.repeat = 0;
            let rewind = if distance >= 0x800 {
                tables::LONG_REWIND_TABLE[token_kind as usize] as usize
            } else {
                tables::SHORT_REWIND_TABLE[token_kind as usize] as usize
            };
            *cursor = cursor.saturating_sub(rewind);
            return;
        }
    }

    state.mark_seen(token);
    state.push_entry(token);
    state.last = token;
}

fn flush_second_pass(state: &mut EncoderState) {
    if state.repeat == 0 {
        return;
    }

    let entry = if state.last == K_REPEAT_SENTINEL {
        ((state.repeat as u64) << 48) | K_REPEAT_TOKEN_D
    } else if let Some(distance) = state.find_previous(state.last) {
        if distance != 0 {
            let d16 = (distance as u16).wrapping_sub(1) & 0x03FF;
            (((d16 as u64) | (((state.repeat - 1) as u64) << 11)) << 37) | K_REPEAT_TOKEN_E
        } else {
            let repeat_token = ((state.repeat as u64) << 48) | K_REPEAT_TOKEN_D;
            state.mark_seen(repeat_token);
            state.push_entry(repeat_token);
            state.last
        }
    } else {
        let repeat_token = ((state.repeat as u64) << 48) | K_REPEAT_TOKEN_D;
        state.mark_seen(repeat_token);
        state.push_entry(repeat_token);
        state.last
    };

    state.mark_seen(entry);
    state.push_entry(entry);
    state.repeat = 0;
    state.last = K_REPEAT_SENTINEL;
}

fn first_pass(state: &mut EncoderState, input: &[u16]) -> usize {
    let mut cursor = 0usize;
    let mut consumed_chars = 0usize;

    let mut result = (2249744775u64 * (input.len() as u32 as u64)) >> 32;
    let mut quota = (result + ((input.len() - result as usize) >> 1) as u64) >> 7;
    while (quota as u32) > 1 {
        let limit = (quota as u32) - 1;
        let mut processed = 0u32;
        while processed < limit {
            let Some((token, kind, token_len)) = build_token(input, cursor) else {
                break;
            };
            consumed_chars += token_len as usize;
            cursor += token_len as usize;
            emit_first_pass(state, input, &mut cursor, token, kind);
            processed += 1;
        }
        let rem = (input.len() - cursor) as u32;
        result = (2249744775u64 * (rem as u64)) >> 32;
        let r32 = result as u32;
        quota = ((r32 + ((rem - r32) >> 1)) >> 7) as u64;
    }

    consumed_chars
}

fn second_pass(state: &mut EncoderState, input: &[u16]) {
    let mut cursor = 0usize;
    while cursor < input.len() {
        let Some((token, kind, token_len)) = build_token_second_pass(input, cursor) else {
            break;
        };
        state.total_units = state.total_units.wrapping_add(token_len as u32);
        cursor += token_len as usize;
        emit_second_pass(state, &mut cursor, token, kind);
    }
    flush_second_pass(state);
}

fn mix_a(words: &[u32], dword_count: usize, md5: &[u32; 4], seed: &[u32; 4]) -> [u32; 2] {
    let md0 = md5[0] | 1;
    let md1 = (md5[1] | 1).wrapping_add(0x13DB_0000);
    let [seed0, seed1, seed2, seed3] = *seed;

    let mut sum = 0u32;
    let mut acc = 0u32;
    let mut p = 0usize;
    let mut remaining = dword_count;

    let loops = ((remaining as u32).wrapping_sub(2) >> 1).wrapping_add(1);
    let mut mul = md0.wrapping_add(seed0);
    for _ in 0..loops {
        acc = acc.wrapping_add(words[p]);
        remaining -= 2;

        let x = acc;
        let hi = x >> 16;
        p += 2;

        let t = x.wrapping_mul(mul).wrapping_sub(hi.wrapping_mul(seed3));
        mul = md0.wrapping_add(seed0);

        let s = t
            .wrapping_mul(seed1)
            .wrapping_add((t >> 16).wrapping_mul(0x689B_6B9F));
        let part1 = s
            .wrapping_mul(0xEA97_0001)
            .wrapping_sub((s >> 16).wrapping_mul(0x3C10_1569));

        let w = words[p - 1].wrapping_add(part1);
        let t2 = w.wrapping_mul(md1).wrapping_sub((w >> 16).wrapping_mul(seed2));
        let temp = t2
            .wrapping_mul(0x59C3_AF2D)
            .wrapping_sub((t2 >> 16).wrapping_mul(0x2232_E0F1));
        acc = (temp >> 16)
            .wrapping_mul(0x35BD_1EC9)
            .wrapping_add(temp.wrapping_mul(0x1EC9_0001));
        sum = sum.wrapping_add(part1.wrapping_add(acc));
    }

    if remaining == 1 {
        acc = acc.wrapping_add(words[p]);
        let t = acc
            .wrapping_mul(md0.wrapping_add(seed0))
            .wrapping_sub((acc >> 16).wrapping_mul(seed3));
        let mut part = t
            .wrapping_mul(seed1)
            .wrapping_sub((t >> 16).wrapping_mul(0x689B_6B9F));
        part = part.wrapping_add((t >> 16).wrapping_mul(0x3964_6B9F));

        let t2 = part
            .wrapping_mul(md1)
            .wrapping_sub((part >> 16).wrapping_mul(seed2));
        let temp = t2
            .wrapping_mul(0x59C3_AF2D)
            .wrapping_sub((t2 >> 16).wrapping_mul(0x2232_E0F1));
        acc = t2
            .wrapping_mul(0x2A18_AF2D)
            .wrapping_add((t2 >> 16).wrapping_mul(0x0294_1F0F))
            .wrapping_add((temp >> 16).wrapping_mul(0x35BD_1EC9));
        sum = sum.wrapping_add(part.wrapping_add(acc));
    }

    [acc, sum]
}

fn mix_b(words: &[u32], dword_count: usize, md5: &[u32; 4], seed: &[u32; 4]) -> [u32; 2] {
    let [seed0, seed1, seed2, seed3] = *seed;
    let md0 = md5[0] | 1;
    let md1 = md5[1] | 1;

    let mut sum = 0u32;
    let mut acc = 0u32;
    let mut p = 0usize;
    let mut remaining = dword_count;

    let loops = ((remaining as u32).wrapping_sub(2) >> 1).wrapping_add(1);
    for _ in 0..loops {
        let x = words[p].wrapping_add(acc);
        remaining -= 2;
        p += 2;

        let t = x.wrapping_mul(md0);
        let a = t
            .wrapping_mul(0xB111_0000)
            .wrapping_sub((t >> 16).wrapping_mul(0x3067_4EEF));
        let b = a.wrapping_mul(seed2);
        let c0 = b.wrapping_sub((a >> 16).wrapping_mul(0x78F7_A461));
        let c = (c0 >> 16)
            .wrapping_mul(seed0)
            .wrapping_sub((a >> 16).wrapping_mul(0x164D_0000))
            .wrapping_sub(b.wrapping_mul(0x4693_0000));
        let d = (c >> 16)
            .wrapping_mul(0x257E_1D83)
            .wrapping_add(c.wrapping_mul(0x1D83_0000));

        let e = words[p - 1].wrapping_add(d);
        let f = e.wrapping_mul(md1);
        let g = f
            .wrapping_mul(0x16F5_0000)
            .wrapping_sub((f >> 16).wrapping_mul(0x5D8B_E90B));
        let h = (g >> 16).wrapping_mul(seed3);
        let i = g.wrapping_mul(0x6901_0000).wrapping_add(h);
        let j = i.wrapping_mul(seed1);
        let k = 0u32
            .wrapping_sub(h)
            .wrapping_sub(g.wrapping_mul(0x6901_0000))
            >> 16;
        let m = k.wrapping_mul(0x7C93_2B89).wrapping_sub(j);
        let n = k
            .wrapping_mul(0xF231_0000)
            .wrapping_sub((m >> 16).wrapping_mul(0x405B_6097))
            .wrapping_add(j.wrapping_mul(0x6097_0000));

        acc = n;
        sum = sum.wrapping_add(d.wrapping_add(acc));
    }

    if remaining == 1 {
        let x = words[p].wrapping_add(acc);
        let t = x.wrapping_mul(md0);
        let a = t
            .wrapping_mul(0xB111_0000)
            .wrapping_sub((t >> 16).wrapping_mul(0x3067_4EEF));
        let b = a.wrapping_mul(seed2);
        let c = (a >> 16)
            .wrapping_mul(0xE9B3_0000)
            .wrapping_sub(b.wrapping_mul(0x4693_0000))
            .wrapping_add(
                (b.wrapping_sub((a >> 16).wrapping_mul(0x78F7_A461)) >> 16).wrapping_mul(seed0),
            );
        let d = (c >> 16)
            .wrapping_mul(0x257E_1D83)
            .wrapping_add(c.wrapping_mul(0x1D83_0000));

        let e = d.wrapping_mul(md1);
        let f = e
            .wrapping_mul(0x16F5_0000)
            .wrapping_sub((e >> 16).wrapping_mul(0x5D8B_E90B));
        let h = (f >> 16).wrapping_mul(seed3);
        let i = f.wrapping_mul(0x6901_0000).wrapping_add(h);
        let j = i.wrapping_mul(seed1);
        let k = 0u32
            .wrapping_sub(h)
            .wrapping_sub(f.wrapping_mul(0x6901_0000))
            >> 16;
        let m = k.wrapping_mul(0x7C93_2B89).wrapping_sub(j);
        let n = k
            .wrapping_mul(0xF231_0000)
            .wrapping_sub((m >> 16).wrapping_mul(0x405B_6097))
            .wrapping_add(j.wrapping_mul(0x6097_0000));

        acc = n;
        sum = sum.wrapping_add(d.wrapping_add(acc));
    }

    [acc, sum]
}

pub fn compute_hash_v1(canonical_input: &str, seeds: &WorkingSeeds) -> Result<String, String> {
    let lowered = canonical_input.to_lowercase();
    let input: Vec<u16> = lowered.encode_utf16().collect();

    let mut state = EncoderState::new();
    let consumed = first_pass(&mut state, &input);
    second_pass(&mut state, &input[consumed..]);
    state.entries[0] = (state.total_units as u64) | (state.count << 32);

    let mut packed: Vec<u16> = Vec::with_capacity((state.count as usize) * 4 + 1);
    for idx in 0..(state.count as usize) {
        let value = state.entries[idx];
        for shift in (0..64).step_by(16) {
            let part = (value >> shift) as u16;
            if part != 0 {
                packed.push(part);
            }
        }
    }
    packed.push(0);

    let packed_bytes: Vec<u8> = packed.iter().flat_map(|w| w.to_le_bytes()).collect();
    let md5 = md5_words(&packed_bytes)?;

    let byte_len = packed_bytes.len();
    let dword_len = byte_len >> 2;
    let mix_count = if (byte_len & 4) == 0 {
        dword_len
    } else {
        dword_len.saturating_sub(1)
    };

    let mut packed_dwords = vec![0u32; (packed.len() + 1) / 2];
    for i in 0..packed_dwords.len() {
        let lo = packed[i * 2] as u32;
        let hi = if i * 2 + 1 < packed.len() {
            packed[i * 2 + 1] as u32
        } else {
            0
        };
        packed_dwords[i] = lo | (hi << 16);
    }

    let (pair_a, pair_b) = if mix_count >= 2 {
        (
            mix_a(&packed_dwords, mix_count, &md5, &seeds.a),
            mix_b(&packed_dwords, mix_count, &md5, &seeds.b),
        )
    } else {
        ([0, 0], [0, 0])
    };

    let mut final8 = [0u8; 8];
    final8[0..4].copy_from_slice(&(pair_a[0] ^ pair_b[0]).to_le_bytes());
    final8[4..8].copy_from_slice(&(pair_a[1] ^ pair_b[1]).to_le_bytes());
    base64_no_crlf(&final8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_v1_known_golden_vector() {
        let canonical = "copyright (c) microsoft. all rights reserved {3822b7ca-c2f4-4889-b8cc-4ce39a8fb81c}.pdd01dcb06ea49f32a0b4deb148-0249-44c4-a8d3-5409e822c599msedgepdfs-1-5-21-673349297-2269585490-1023937497-500";
        let hash = compute_hash_v1(canonical, &WorkingSeeds::default()).expect("hash ok");
        assert_eq!(hash, "JOBZ2dl4dKM=");
    }
}
