//! Microsoft Edge Read Aloud (online neural TTS) client.
//!
//! Connects to Edge's Read Aloud voice catalog and WebSocket synthesis endpoint
//! using the v2 `Sec-MS-GEC` DRM handshake (no API key required).

use base64::{engine::general_purpose::STANDARD, Engine as _};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

use super::secrets::safe_request_error;
use super::speech::{SpeechAudio, SpeechVoice};

const BASE_URL: &str = "speech.platform.bing.com/consumer/speech/synthesize/readaloud";
const TRUSTED_CLIENT_TOKEN: &str = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const CHROMIUM_MAJOR_VERSION: &str = "143";
const SEC_MS_GEC_VERSION: &str = "2-143.0.3650.75";
const WIN_EPOCH: i64 = 11_644_473_600;

/// Clock offset (server_unix - local_unix) learned from HTTP 403 `Date` headers.
static CLOCK_SKEW_SECS: AtomicI64 = AtomicI64::new(0);

const SHA256_INITIAL: [u32; 8] = [
    0x6A09_E667, 0xBB67_AE85, 0x3C6E_F372, 0xA54F_F53A,
    0x510E_527F, 0x9B05_688C, 0x1F83_D9AB, 0x5BE0_CD19,
];

const SHA256_STATE: [u32; 8] = [
    0xFD9F_BEA2, 0x9124_3CE7, 0xBE49_9094, 0xCD2E_1E0A,
    0x6C00_6F49, 0x04BD_35AB, 0xFEB0_A7E4, 0x03EF_FBD2,
];

const SHA256_SCHEDULE: [u32; 14] = [
    0xEB24_BF9E, 0x1558_691F, 0xA0C0_9EE2, 0x0CFA_32BA,
    0xA622_EE8C, 0xD1DD_9491, 0xC0DD_25A0, 0xF9E7_0AB6,
    0xF0C3_1573, 0x7058_CE4E, 0x7188_E606, 0x00E5_AB33,
    0xD258_B060, 0x7276_6564,
];

const SHA256_ROUND_CONSTANTS: [u32; 64] = [
    0x428A_2F98, 0x7137_4491, 0xB5C0_FBCF, 0xE9B5_DBA5,
    0x3956_C25B, 0x59F1_11F1, 0x923F_82A4, 0xAB1C_5ED5,
    0xD807_AA98, 0x1283_5B01, 0x2431_85BE, 0x550C_7DC3,
    0x72BE_5D74, 0x80DE_B1FE, 0x9BDC_06A7, 0xC19B_F174,
    0xE49B_69C1, 0xEFBE_4786, 0x0FC1_9DC6, 0x240C_A1CC,
    0x2DE9_2C6F, 0x4A74_84AA, 0x5CB0_A9DC, 0x76F9_88DA,
    0x983E_5152, 0xA831_C66D, 0xB003_27C8, 0xBF59_7FC7,
    0xC6E0_0BF3, 0xD5A7_9147, 0x06CA_6351, 0x1429_2967,
    0x27B7_0A85, 0x2E1B_2138, 0x4D2C_6DFC, 0x5338_0D13,
    0x650A_7354, 0x766A_0ABB, 0x81C2_C92E, 0x9272_2C85,
    0xA2BF_E8A1, 0xA81A_664B, 0xC24B_8B70, 0xC76C_51A3,
    0xD192_E819, 0xD699_0624, 0xF40E_3585, 0x106A_A070,
    0x19A4_C116, 0x1E37_6C08, 0x2748_774C, 0x34B0_BCB5,
    0x391C_0CB3, 0x4ED8_AA4A, 0x5B9C_CA4F, 0x682E_6FF3,
    0x748F_82EE, 0x78A5_636F, 0x84C8_7814, 0x8CC7_0208,
    0x90BE_FFFA, 0xA450_6CEB, 0xBEF9_A3F7, 0xC671_78F2,
];

const SHA256_ADJUSTMENT: u32 = 0xC9DC_06A7;
const SHA256_SIGMA0_ADJUSTMENT: u32 = 0x059C_0B80;
const SHA256_SIGMA1_ADJUSTMENT: u32 = 0x000B_92C0;

const CS64_COEFFICIENTS: [(u32, u32); 14] = [
    (0xE82E_91B1, 0xB327_00D0),
    (0x44DE_24C6, 0x88DF_F51D),
    (0x3BEB_65BC, 0x2951_4038),
    (0xC89C_5933, 0xB328_CBDF),
    (0x8D1E_C211, 0xD405_B4D5),
    (0x314E_F5D5, 0x26E5_5F3C),
    (0xE924_91B1, 0x6078_01C6),
    (0xF0A5_B9D5, 0x82B2_C1FB),
    (0x0606_4CF3, 0xFA51_A3DA),
    (0xDA79_FA60, 0x207C_C464),
    (0xBED2_0560, 0x3C3C_74F3),
    (0x89F9_C9F8, 0xD2D1_4B61),
    (0x35FA_38C6, 0xBB04_A2C1),
    (0xCB49_E3C6, 0xC562_6167),
];
const CS64_FACTOR: u32 = 0x8289_3933;
const CS64_ADJUSTMENT0: u32 = 0xF2F9_0B1A;
const CS64_ADJUSTMENT1: u32 = 0x0B1A_0000;

#[inline]
fn sigma0(v: u32) -> u32 {
    v.rotate_right(7) ^ v.rotate_right(18) ^ (v >> 3)
}

#[inline]
fn sigma1(v: u32) -> u32 {
    v.rotate_right(17) ^ v.rotate_right(19) ^ (v >> 10)
}

fn sha256_rounds(state: [u32; 8], words: &[u32; 64], first_round: usize) -> [u32; 8] {
    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
    let use_block_adj = first_round == 14;
    for index in first_round..64 {
        let k = if use_block_adj && index == 14 {
            SHA256_ADJUSTMENT
        } else {
            SHA256_ROUND_CONSTANTS[index]
        };
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = g ^ (e & (f ^ g));
        let t1 = h
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(k)
            .wrapping_add(words[index]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) | (c & (a | b));
        let t2 = s0.wrapping_add(maj);

        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(t1);
        d = c;
        c = b;
        b = a;
        a = t1.wrapping_add(t2);
    }
    [a, b, c, d, e, f, g, h]
}

fn expand_sha256_schedule(words: &mut Vec<u32>, first_word: usize) {
    for index in first_word..64 {
        let s1 = sigma1(words[index - 2]);
        let s0 = sigma0(words[index - 15]);
        let next = s1
            .wrapping_add(words[index - 7])
            .wrapping_add(s0)
            .wrapping_add(words[index - 16]);
        words.push(next);
    }
}

fn sha256_init(prefix7: &[u8]) -> [u32; 8] {
    let mut words = Vec::with_capacity(64);
    words.resize(14, 0u32);
    let w14 = ((prefix7[0] as u32) << 16) | ((prefix7[1] as u32) << 8) | (prefix7[2] as u32);
    let w15 = u32::from_be_bytes([prefix7[3], prefix7[4], prefix7[5], prefix7[6]]);
    words.push(w14);
    words.push(w15);
    for index in 16..30 {
        let mut value = SHA256_SCHEDULE[index - 16];
        if index - 2 >= 14 {
            let s1 = sigma1(words[index - 2]);
            value = value.wrapping_add(if index == 16 {
                s1 ^ SHA256_SIGMA1_ADJUSTMENT
            } else {
                s1
            });
        }
        if index - 7 >= 14 {
            value = value.wrapping_add(words[index - 7]);
        }
        if index - 15 >= 14 {
            let s0 = sigma0(words[index - 15]);
            value = value.wrapping_add(if index == 29 {
                s0 ^ SHA256_SIGMA0_ADJUSTMENT
            } else {
                s0
            });
        }
        words.push(value);
    }
    let w30 = sigma1(words[28])
        .wrapping_add(words[23])
        .wrapping_add(sigma0(words[15]))
        .wrapping_add(words[14])
        .wrapping_add(SHA256_ADJUSTMENT)
        .wrapping_sub(SHA256_ROUND_CONSTANTS[14]);
    words.push(w30);
    expand_sha256_schedule(&mut words, 31);
    let arr: [u32; 64] = words.try_into().expect("64 schedule words");
    let working = sha256_rounds(SHA256_STATE, &arr, 14);
    let mut out = [0u32; 8];
    for i in 0..8 {
        out[i] = SHA256_INITIAL[i].wrapping_add(working[i]);
    }
    out
}

fn sha256_digest(data: &[u8]) -> [u8; 32] {
    assert!(data.len() >= 7);
    let length = 57 + data.len();
    let pad_zeros = (55isize - length as isize).rem_euclid(64) as usize;
    let mut padded = Vec::with_capacity(data.len() - 7 + 1 + pad_zeros + 8);
    padded.extend_from_slice(&data[7..]);
    padded.push(0x80);
    padded.resize(padded.len() + pad_zeros, 0);
    padded.extend_from_slice(&((length as u64) * 8).to_be_bytes());

    let mut state = sha256_init(&data[..7]);
    for block in padded.chunks_exact(64) {
        let mut words = Vec::with_capacity(64);
        for chunk in block.chunks_exact(4) {
            words.push(u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
        }
        expand_sha256_schedule(&mut words, 16);
        let arr: [u32; 64] = words.try_into().expect("64 block words");
        let working = sha256_rounds(state, &arr, 0);
        for i in 0..8 {
            state[i] = state[i].wrapping_add(working[i]);
        }
    }

    let mut out = [0u8; 32];
    for (i, word) in state.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn words_le4_even(data: &[u8]) -> Vec<u32> {
    let pad = (4 - (data.len() % 4)) % 4;
    let mut padded = Vec::with_capacity(data.len() + pad);
    padded.extend_from_slice(data);
    padded.resize(data.len() + pad, 0);
    let mut words: Vec<u32> = padded
        .chunks_exact(4)
        .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect();
    if words.len() % 2 == 1 {
        words.push(0);
    }
    words
}

fn cs64_digest(data: &[u8], digest: &[u8; 32]) -> (u32, u32) {
    let key_a = u32::from_le_bytes([digest[0], digest[1], digest[2], digest[3]]) | 1;
    let key_b = u32::from_le_bytes([digest[4], digest[5], digest[6], digest[7]]) | 1;
    let factors = [key_a.wrapping_mul(CS64_FACTOR), key_b.wrapping_mul(CS64_FACTOR)];

    let mut terms: Vec<u32> = Vec::with_capacity(CS64_COEFFICIENTS.len() + data.len() / 4 + 2);
    let mut offsets: Vec<u32> = Vec::with_capacity(CS64_COEFFICIENTS.len() + data.len() / 4 + 2);
    for (index, &(coeff, offset)) in CS64_COEFFICIENTS.iter().enumerate() {
        terms.push(coeff.wrapping_mul(factors[index % 2]));
        offsets.push(offset);
    }

    let mut prefixed = Vec::with_capacity(1 + data.len());
    prefixed.push(0);
    prefixed.extend_from_slice(data);
    for (index, word) in words_le4_even(&prefixed).into_iter().enumerate() {
        let mut term = word.wrapping_mul(if index % 2 == 0 { key_a } else { key_b });
        let mut offset = word
            .rotate_left(16)
            .wrapping_mul(if index % 2 == 0 { 0xEF05_69FB } else { 0xC317_13DB });
        if index == 0 {
            term = term.wrapping_add(CS64_ADJUSTMENT0.wrapping_mul(factors[0]));
            offset = offset.wrapping_add(CS64_ADJUSTMENT1);
        }
        terms.push(term);
        offsets.push(offset);
    }

    let mut swap_acc = 0u32;
    let mut swap_last = 0u32;
    let mut state = 0u32;
    let mut acc = 0u32;

    for index in (0..terms.len()).step_by(2) {
        let x = terms[index];
        let y = terms[index + 1];

        let t0 = offsets[index].wrapping_add(x).rotate_left(16);
        let q0 = t0.wrapping_mul(0x76F5_0F34);
        swap_acc = swap_acc.wrapping_add(q0.rotate_left(16).wrapping_mul(0xC3EF_EA97).wrapping_add(q0));

        let t1 = offsets[index + 1].wrapping_add(y).rotate_left(16);
        let q1 = t1.wrapping_mul(0x1881_CE3C);
        swap_last = q1.rotate_left(16).wrapping_mul(0x35BD_1EC9).wrapping_add(q1);
        swap_acc = swap_acc.wrapping_add(swap_last);

        state = state.wrapping_mul(key_a).wrapping_add(x);
        state = state.rotate_left(16).wrapping_mul(0xCF98_B111);
        state = state.rotate_left(16).wrapping_mul(0x8708_5B9F);
        state = state.rotate_left(16).wrapping_mul(0x12CE_B96D);
        state = state.rotate_left(16).wrapping_mul(0x257E_1D83);
        acc = acc.wrapping_add(state);

        let t2 = state.wrapping_mul(key_b).wrapping_add(y);
        let t2 = t2.rotate_left(16).wrapping_mul(0xA274_16F5);
        let t2 = t2.rotate_left(16).wrapping_mul(0xD383_96FF);
        state = t2
            .rotate_left(16)
            .wrapping_mul(0x7C93_2B89)
            .rotate_left(16)
            .wrapping_mul(0xBFA4_9F69);
        acc = acc.wrapping_add(state);
    }

    (swap_last ^ state, swap_acc ^ acc)
}

fn upper_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0F) as usize] as char);
    }
    out
}

pub(crate) fn generate_sec_ms_gec_v2(unix_secs: i64) -> String {
    let mut ticks = unix_secs + WIN_EPOCH;
    ticks -= ticks.rem_euclid(300);
    let ticks_100ns = (ticks as i128) * 10_000_000;
    let payload = format!("{ticks_100ns}{TRUSTED_CLIENT_TOKEN}");
    let digest = sha256_digest(payload.as_bytes());
    let (w0, w1) = cs64_digest(payload.as_bytes(), &digest);
    let mut cs64_bytes = [0u8; 8];
    cs64_bytes[..4].copy_from_slice(&w0.to_le_bytes());
    cs64_bytes[4..].copy_from_slice(&w1.to_le_bytes());
    format!("{}-{}", upper_hex(&cs64_bytes), upper_hex(&digest))
}

fn current_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn adjusted_unix_secs() -> i64 {
    current_unix_secs() + CLOCK_SKEW_SECS.load(Ordering::Relaxed)
}

fn random_muid_cookie() -> String {
    format!(
        "muid={};",
        uuid::Uuid::new_v4().simple().to_string().to_uppercase()
    )
}

/// Parse an HTTP `Date` header (IMF-fixdate / RFC 2822, e.g. `Thu, 03 Dec 2026 18:30:00 GMT`)
/// into UTC Unix seconds.
fn parse_http_date_unix(date: &str) -> Option<i64> {
    let rest = date.split_once(',').map(|(_, r)| r).unwrap_or(date).trim();
    let parts: Vec<&str> = rest.split_whitespace().collect();
    if parts.len() < 4 {
        return None;
    }
    let day: i64 = parts[0].parse().ok()?;
    let month: i64 = match parts[1].to_ascii_lowercase().as_str() {
        "jan" => 1,
        "feb" => 2,
        "mar" => 3,
        "apr" => 4,
        "may" => 5,
        "jun" => 6,
        "jul" => 7,
        "aug" => 8,
        "sep" => 9,
        "oct" => 10,
        "nov" => 11,
        "dec" => 12,
        _ => return None,
    };
    let year: i64 = parts[2].parse().ok()?;
    let mut hms = parts[3].split(':');
    let hour: i64 = hms.next()?.parse().ok()?;
    let minute: i64 = hms.next()?.parse().ok()?;
    let second: i64 = hms.next()?.parse().ok()?;

    // Howard Hinnant's civil-from-days inverse (days since 1970-01-01).
    let y = year - i64::from(month <= 2);
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let m = month + if month > 2 { -3 } else { 9 };
    let doy = (153 * m + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;

    Some(days * 86_400 + hour * 3_600 + minute * 60 + second)
}

fn adjust_clock_skew_from_date(date_header: &str) -> bool {
    let Some(server_secs) = parse_http_date_unix(date_header) else {
        return false;
    };
    let local_secs = current_unix_secs();
    CLOCK_SKEW_SECS.store(server_secs - local_secs, Ordering::Relaxed);
    true
}

fn js_utc_timestamp(unix_secs: i64) -> String {
    // Format: `Thu Dec 03 2026 18:30:00 GMT+0000 (Coordinated Universal Time)`
    let days_since_epoch = unix_secs.div_euclid(86_400);
    let secs_of_day = unix_secs.rem_euclid(86_400);
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    // 1970-01-01 was a Thursday (index 4).
    const WD: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const MO: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun",
        "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let wday = WD[(days_since_epoch + 4).rem_euclid(7) as usize];

    let z = days_since_epoch + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    year += i64::from(month <= 2);

    let mon = MO[(month - 1) as usize];
    format!("{wday} {mon} {day:02} {year:04} {hour:02}:{minute:02}:{second:02} GMT+0000 (Coordinated Universal Time)")
}

fn user_agent() -> String {
    format!(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/{CHROMIUM_MAJOR_VERSION}.0.0.0"
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RawEdgeVoice {
    short_name: String,
    friendly_name: Option<String>,
    gender: Option<String>,
    locale: Option<String>,
}

fn clean_friendly_name(short_name: &str, friendly: Option<&str>, locale: &str) -> String {
    let base = friendly
        .unwrap_or(short_name)
        .trim()
        .strip_prefix("Microsoft ")
        .unwrap_or_else(|| friendly.unwrap_or(short_name).trim());
    // FriendlyName usually looks like "Microsoft EmmaMultilingual Online (Natural) - English (United States)".
    let short_label = base.split(" - ").next().unwrap_or(base).trim();
    let short_label = short_label
        .strip_suffix(" Online (Natural)")
        .or_else(|| short_label.strip_suffix(" (Natural)"))
        .unwrap_or(short_label)
        .trim();
    if short_label.is_empty() {
        short_name.to_owned()
    } else if locale.is_empty() {
        short_label.to_owned()
    } else {
        format!("{short_label} ({locale})")
    }
}

pub async fn list_voices(client: &reqwest::Client) -> Result<Vec<SpeechVoice>, String> {
    let sec_ch_ua = format!(
        "\" Not;A Brand\";v=\"99\", \"Microsoft Edge\";v=\"{CHROMIUM_MAJOR_VERSION}\", \"Chromium\";v=\"{CHROMIUM_MAJOR_VERSION}\""
    );
    let ua = user_agent();

    let mut retried = false;
    let payload: Vec<RawEdgeVoice> = loop {
        let token = generate_sec_ms_gec_v2(adjusted_unix_secs());
        let url = format!(
            "https://{BASE_URL}/voices/list?trustedclienttoken={TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC={token}&Sec-MS-GEC-Version={SEC_MS_GEC_VERSION}"
        );
        let response = client
            .get(&url)
            .header("Authority", "speech.platform.bing.com")
            .header("Sec-CH-UA", &sec_ch_ua)
            .header("Sec-CH-UA-Mobile", "?0")
            .header("Accept", "*/*")
            .header("Sec-Fetch-Site", "none")
            .header("Sec-Fetch-Mode", "cors")
            .header("Sec-Fetch-Dest", "empty")
            .header("User-Agent", &ua)
            .header("Accept-Language", "en-US,en;q=0.9")
            .header("Cookie", random_muid_cookie())
            .send()
            .await
            .map_err(|err| safe_request_error("Could not reach Microsoft Edge TTS", err))?;

        if response.status().as_u16() == 403 && !retried {
            if let Some(date) = response
                .headers()
                .get(reqwest::header::DATE)
                .and_then(|v| v.to_str().ok())
            {
                if adjust_clock_skew_from_date(date) {
                    retried = true;
                    continue;
                }
            }
        }

        if !response.status().is_success() {
            return Err(format!(
                "Microsoft Edge TTS rejected the voice list request ({}).",
                response.status()
            ));
        }

        break response
            .json()
            .await
            .map_err(|_| "Microsoft Edge TTS returned an unreadable voice list.".to_string())?;
    };

    let mut voices: Vec<(bool, String, SpeechVoice)> = payload
        .into_iter()
        .filter(|v| !v.short_name.trim().is_empty())
        .map(|v| {
            let locale = v.locale.unwrap_or_default();
            let gender = v.gender.unwrap_or_default();
            let is_en = locale.to_ascii_lowercase().starts_with("en-");
            let name = clean_friendly_name(&v.short_name, v.friendly_name.as_deref(), &locale);
            let detail = match (locale.is_empty(), gender.is_empty()) {
                (false, false) => Some(format!("{locale}, {gender}")),
                (false, true) => Some(locale.clone()),
                (true, false) => Some(gender),
                (true, true) => None,
            };
            let sort_key = format!("{locale}|{}", v.short_name);
            (
                !is_en,
                sort_key,
                SpeechVoice {
                    id: v.short_name,
                    name,
                    detail,
                },
            )
        })
        .collect();

    voices.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    Ok(voices.into_iter().map(|(_, _, v)| v).collect())
}

fn sanitize_ssml_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        let code = ch as u32;
        // Strip XML-incompatible control characters (keep \t, \n, \r).
        if matches!(code, 0x00..=0x08 | 0x0B..=0x0C | 0x0E..=0x1F) {
            out.push(' ');
            continue;
        }
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '\'' => out.push_str("&apos;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
    out
}

fn edge_voice_is_safe(voice: &str) -> bool {
    !voice.is_empty()
        && voice.len() <= 128
        && !voice.chars().any(|c| c.is_control() || matches!(c, '<' | '>' | '&' | '\'' | '"'))
}

fn parse_binary_audio_frame(bytes: &[u8]) -> Result<&[u8], String> {
    if bytes.len() < 2 {
        return Err("Microsoft Edge TTS sent a malformed audio frame.".into());
    }
    let header_len = u16::from_be_bytes([bytes[0], bytes[1]]) as usize;
    if 2 + header_len > bytes.len() {
        return Err("Microsoft Edge TTS sent a truncated audio header.".into());
    }
    let header_str = std::str::from_utf8(&bytes[2..2 + header_len]).unwrap_or("");
    let mut is_audio = false;
    let mut is_mpeg_or_none = true;
    for line in header_str.split("\r\n") {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim();
            let val = v.trim();
            if key.eq_ignore_ascii_case("Path") {
                is_audio = val.eq_ignore_ascii_case("audio");
            } else if key.eq_ignore_ascii_case("Content-Type") {
                is_mpeg_or_none = val.eq_ignore_ascii_case("audio/mpeg");
            }
        }
    }
    if !is_audio || !is_mpeg_or_none {
        return Err("Microsoft Edge TTS sent an unexpected binary payload.".into());
    }
    Ok(&bytes[2 + header_len..])
}

pub async fn speak(voice: &str, text: &str) -> Result<SpeechAudio, String> {
    let _ = tokio_rustls::rustls::crypto::ring::default_provider().install_default();
    let voice = voice.trim();
    if !edge_voice_is_safe(voice) {
        return Err("Invalid Edge TTS voice.".into());
    }
    let escaped = sanitize_ssml_text(text.trim());
    if escaped.is_empty() {
        return Err("Nothing to read.".into());
    }

    let mut retried = false;
    loop {
        let now_secs = adjusted_unix_secs();
        let token = generate_sec_ms_gec_v2(now_secs);
        let conn_id = uuid::Uuid::new_v4().simple().to_string();
        let ws_url = format!(
            "wss://{BASE_URL}/edge/v1?TrustedClientToken={TRUSTED_CLIENT_TOKEN}&ConnectionId={conn_id}&Sec-MS-GEC={token}&Sec-MS-GEC-Version={SEC_MS_GEC_VERSION}"
        );

        let mut request = ws_url
            .into_client_request()
            .map_err(|e| format!("Failed to build Edge TTS request: {e}"))?;
        let headers = request.headers_mut();
        headers.insert("Pragma", "no-cache".parse().unwrap());
        headers.insert("Cache-Control", "no-cache".parse().unwrap());
        headers.insert(
            "Origin",
            "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold"
                .parse()
                .unwrap(),
        );
        headers.insert(
            "User-Agent",
            user_agent()
                .parse()
                .map_err(|e| format!("Invalid Edge User-Agent: {e}"))?,
        );
        headers.insert("Accept-Language", "en-US,en;q=0.9".parse().unwrap());
        headers.insert(
            "Cookie",
            random_muid_cookie()
                .parse()
                .map_err(|e| format!("Invalid Edge cookie: {e}"))?,
        );

        let connect_res = tokio::time::timeout(
            Duration::from_secs(15),
            tokio_tungstenite::connect_async(request),
        )
        .await
        .map_err(|_| "Microsoft Edge TTS connection timed out.".to_string())?;

        let (mut ws, _) = match connect_res {
            Ok(pair) => pair,
            Err(tokio_tungstenite::tungstenite::Error::Http(resp)) => {
                let status = resp.status().as_u16();
                if status == 403 && !retried {
                    if let Some(date) = resp
                        .headers()
                        .get("date")
                        .and_then(|v| v.to_str().ok())
                    {
                        if adjust_clock_skew_from_date(date) {
                            retried = true;
                            continue;
                        }
                    }
                }
                return Err(format!(
                    "Microsoft Edge TTS rejected the connection ({status}). Try again or switch voices."
                ));
            }
            Err(err) => {
                return Err(format!("Could not connect to Microsoft Edge TTS: {err}"));
            }
        };

        let timestamp = js_utc_timestamp(now_secs);
        let config_msg = format!(
            "X-Timestamp:{timestamp}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n\
             {{\"context\":{{\"synthesis\":{{\"audio\":{{\"metadataoptions\":{{\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"false\"}},\"outputFormat\":\"audio-24khz-48kbitrate-mono-mp3\"}}}}}}}}\r\n"
        );
        let req_id = uuid::Uuid::new_v4().simple().to_string();
        let ssml = format!(
            "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>\
             <voice name='{voice}'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>{escaped}</prosody></voice>\
             </speak>"
        );
        let ssml_msg = format!(
            "X-RequestId:{req_id}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:{timestamp}Z\r\nPath:ssml\r\n\r\n{ssml}"
        );

        let mp3_bytes = tokio::time::timeout(Duration::from_secs(30), async {
            ws.send(Message::Text(config_msg.into()))
                .await
                .map_err(|e| format!("Failed to send Edge TTS config: {e}"))?;
            ws.send(Message::Text(ssml_msg.into()))
                .await
                .map_err(|e| format!("Failed to send Edge TTS text: {e}"))?;

            let mut audio = Vec::new();
            let mut turn_ended = false;
            while let Some(frame) = ws.next().await {
                match frame {
                    Ok(Message::Text(txt)) => {
                        if let Some((hdr, _)) = txt.split_once("\r\n\r\n") {
                            let is_end = hdr.lines().any(|line| {
                                line.split_once(':')
                                    .is_some_and(|(k, v)| k.trim().eq_ignore_ascii_case("Path") && v.trim() == "turn.end")
                            });
                            if is_end {
                                turn_ended = true;
                                break;
                            }
                        }
                    }
                    Ok(Message::Binary(bin)) => {
                        let chunk = parse_binary_audio_frame(&bin)?;
                        if !chunk.is_empty() {
                            audio.extend_from_slice(chunk);
                        }
                    }
                    Ok(Message::Close(_)) => break,
                    Ok(Message::Ping(_) | Message::Pong(_) | Message::Frame(_)) => {}
                    Err(err) => return Err(format!("Microsoft Edge TTS stream failed: {err}")),
                }
            }
            let _ = ws.close(None).await;
            if !turn_ended && audio.is_empty() {
                return Err("Microsoft Edge TTS closed the connection before sending audio.".into());
            }
            if audio.is_empty() {
                return Err("Microsoft Edge TTS returned no audio for this text.".into());
            }
            Ok(audio)
        })
        .await
        .map_err(|_| "Microsoft Edge TTS timed out waiting for audio.".to_string())??;

        return Ok(SpeechAudio {
            audio: STANDARD.encode(mp3_bytes),
            mime_type: "audio/mpeg".into(),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sec_ms_gec_v2_matches_known_format_and_determinism() {
        // (1_700_000_100 + 11_644_473_600) % 300 == 0, so +0 and +120 share a 5-min bucket.
        let t1 = generate_sec_ms_gec_v2(1_700_000_100);
        let t2 = generate_sec_ms_gec_v2(1_700_000_220);
        assert_eq!(t1, t2);
        let (cs64, sha) = t1.split_once('-').expect("dash separator");
        assert_eq!(cs64.len(), 16);
        assert_eq!(sha.len(), 64);
        assert!(cs64.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_lowercase()));
        assert!(sha.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_lowercase()));
        // Different 5-min bucket produces a different token.
        let t3 = generate_sec_ms_gec_v2(1_700_000_400);
        assert_ne!(t1, t3);
    }

    #[test]
    fn parses_http_date_and_formats_js_timestamp() {
        let secs = parse_http_date_unix("Thu, 03 Dec 2026 18:30:05 GMT").unwrap();
        assert_eq!(
            js_utc_timestamp(secs),
            "Thu Dec 03 2026 18:30:05 GMT+0000 (Coordinated Universal Time)"
        );
    }

    #[test]
    fn sanitizes_xml_and_control_characters() {
        let raw = "Hi <there> & \"friends\"\x00\x07!";
        assert_eq!(sanitize_ssml_text(raw), "Hi &lt;there&gt; &amp; &quot;friends&quot;  !");
    }

    #[test]
    fn parses_edge_binary_audio_frame() {
        let hdr = b"X-RequestId:123\r\nContent-Type:audio/mpeg\r\nPath:audio\r\n\r\n";
        let payload = b"ID3dummy";
        let mut frame = Vec::new();
        frame.extend_from_slice(&(hdr.len() as u16).to_be_bytes());
        frame.extend_from_slice(hdr);
        frame.extend_from_slice(payload);
        assert_eq!(parse_binary_audio_frame(&frame).unwrap(), payload);
    }

    #[tokio::test]
    #[ignore = "live network check against Microsoft Edge TTS"]
    async fn edge_tts_live_smoke() {
        let _ = tokio_rustls::rustls::crypto::ring::default_provider().install_default();
        let client = reqwest::Client::new();
        let voices = list_voices(&client).await.expect("voice list");
        assert!(voices.len() > 100, "expected >100 voices, got {}", voices.len());
        let audio = speak("en-US-EmmaMultilingualNeural", "Hello from Spacron.")
            .await
            .expect("speak");
        assert_eq!(audio.mime_type, "audio/mpeg");
        assert!(!audio.audio.is_empty());
    }
}
