//! Zero-dependency cryptographic primitives backed by Windows CryptoAPI (MD5, SHA-256, Base64).

use crate::reg::from_wide_slice;
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Security::Cryptography::{
    CryptAcquireContextW, CryptBinaryToStringW, CryptCreateHash, CryptDestroyHash,
    CryptGetHashParam, CryptHashData, CryptReleaseContext, ALG_ID, CALG_MD5, CALG_SHA_256,
    CRYPT_STRING, CRYPT_STRING_BASE64, CRYPT_STRING_NOCRLF, CRYPT_VERIFYCONTEXT, HP_HASHSIZE,
    HP_HASHVAL, PROV_RSA_AES, PROV_RSA_FULL,
};

fn hash_crypto_alg(alg_id: ALG_ID, provider_type: u32, data: &[u8]) -> Result<Vec<u8>, String> {
    unsafe {
        let mut prov = 0usize;
        CryptAcquireContextW(
            &mut prov,
            PCWSTR::null(),
            PCWSTR::null(),
            provider_type,
            CRYPT_VERIFYCONTEXT,
        )
        .map_err(|e| format!("CryptAcquireContextW failed: {e}"))?;

        let mut hash = 0usize;
        let create_res = CryptCreateHash(prov, alg_id, 0, 0, &mut hash);
        if let Err(e) = create_res {
            let _ = CryptReleaseContext(prov, 0);
            return Err(format!("CryptCreateHash failed: {e}"));
        }

        let res = (|| -> Result<Vec<u8>, String> {
            CryptHashData(hash, data, 0).map_err(|e| format!("CryptHashData failed: {e}"))?;

            let mut hash_len = 0u32;
            let mut hash_len_size = std::mem::size_of::<u32>() as u32;
            CryptGetHashParam(
                hash,
                HP_HASHSIZE,
                Some(&mut hash_len as *mut u32 as *mut u8),
                &mut hash_len_size,
                0,
            )
            .map_err(|e| format!("CryptGetHashParam(HP_HASHSIZE) failed: {e}"))?;

            let mut out = vec![0u8; hash_len as usize];
            if hash_len > 0 {
                CryptGetHashParam(hash, HP_HASHVAL.0, Some(out.as_mut_ptr()), &mut hash_len, 0)
                    .map_err(|e| format!("CryptGetHashParam(HP_HASHVAL) failed: {e}"))?;
            }
            Ok(out)
        })();

        let _ = CryptDestroyHash(hash);
        let _ = CryptReleaseContext(prov, 0);
        res
    }
}

pub fn md5_words(data: &[u8]) -> Result<[u32; 4], String> {
    let digest = hash_crypto_alg(CALG_MD5, PROV_RSA_FULL, data)?;
    if digest.len() != 16 {
        return Err(format!("Unexpected MD5 length: {}", digest.len()));
    }
    let mut words = [0u32; 4];
    for i in 0..4 {
        words[i] = u32::from_le_bytes([
            digest[i * 4],
            digest[i * 4 + 1],
            digest[i * 4 + 2],
            digest[i * 4 + 3],
        ]);
    }
    Ok(words)
}

#[allow(dead_code)]
pub fn sha256_bytes(data: &[u8]) -> Result<Vec<u8>, String> {
    hash_crypto_alg(CALG_SHA_256, PROV_RSA_AES, data)
}

pub fn base64_no_crlf(data: &[u8]) -> Result<String, String> {
    unsafe {
        let flags = CRYPT_STRING(CRYPT_STRING_BASE64.0 | CRYPT_STRING_NOCRLF);
        let mut chars = 0u32;
        if !CryptBinaryToStringW(data, flags, PWSTR::null(), &mut chars).as_bool() {
            return Err("CryptBinaryToStringW(size) failed".into());
        }

        let mut buf = vec![0u16; chars as usize + 1];
        if !CryptBinaryToStringW(data, flags, PWSTR(buf.as_mut_ptr()), &mut chars).as_bool() {
            return Err("CryptBinaryToStringW(data) failed".into());
        }

        Ok(from_wide_slice(&buf))
    }
}
