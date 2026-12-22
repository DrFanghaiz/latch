//! Static lookup tables for the Windows 11 `UserChoiceLatest` (HashVersion = 1) codec.
//!
//! Lookup table assets derived from `cssxn/UserChoiceLatestHash` (MIT License, Copyright (c) 2026 cssxn).

pub const TOKEN_REGION: &[u8] = include_bytes!("tables/token_region.bin");
pub const LONG_REWIND_TABLE: &[u8] = include_bytes!("tables/long_rewind.bin");
pub const FALLBACK_TOKEN_CODE_TABLE: &[u8] = include_bytes!("tables/fallback_token_code.bin");
pub const BYTE_CLASS_TABLE: &[u8] = include_bytes!("tables/byte_class.bin");
pub const TOKEN_BIT_WIDTH_TABLE: &[u8] = include_bytes!("tables/token_bit_width.bin");
pub const SHORT_REWIND_TABLE: &[u8] = include_bytes!("tables/short_rewind.bin");
