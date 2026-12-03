//! Fully-offline Kokoro 82M local text-to-speech via ONNX Runtime (`ort`).
//!
//! Uses the Apache-2.0 `kokoro-v1.0.int8.onnx` model, `voices-v1.0.bin` style
//! embeddings, and Misaki US/UK English lexicons with a pure-Rust rule-based
//! G2P fallback (zero GPL dependencies).

use base64::{engine::general_purpose::STANDARD, Engine as _};
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::{Tensor, TensorElementType};
use serde_json::Value;
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::sync::Mutex;

use super::models::{get_models_dir, KOKORO_FILES};
use super::parakeet::ensure_ort_dylib;
use super::speech::{SpeechAudio, SpeechVoice};

const SAMPLE_RATE: u32 = 24_000;
const STYLE_DIM: usize = 256;
const MAX_TOKENS_PER_CHUNK: usize = 400;
const INTER_CHUNK_SILENCE_SAMPLES: usize = 2_400; // 100 ms @ 24 kHz

/// 28 American and British English Kokoro v1.0 voices, ordered with top-rated
/// picks first.
pub const KOKORO_VOICES: &[(&str, &str, &str)] = &[
    ("af_heart", "Heart (US, Female)", "US English, Female"),
    ("af_bella", "Bella (US, Female)", "US English, Female"),
    ("af_nicole", "Nicole (US, Female)", "US English, Female"),
    ("af_sarah", "Sarah (US, Female)", "US English, Female"),
    ("af_sky", "Sky (US, Female)", "US English, Female"),
    ("am_michael", "Michael (US, Male)", "US English, Male"),
    ("am_fenrir", "Fenrir (US, Male)", "US English, Male"),
    ("am_puck", "Puck (US, Male)", "US English, Male"),
    ("bf_emma", "Emma (UK, Female)", "UK English, Female"),
    ("bm_george", "George (UK, Male)", "UK English, Male"),
    ("af_alloy", "Alloy (US, Female)", "US English, Female"),
    ("af_aoede", "Aoede (US, Female)", "US English, Female"),
    ("af_jessica", "Jessica (US, Female)", "US English, Female"),
    ("af_kore", "Kore (US, Female)", "US English, Female"),
    ("af_nova", "Nova (US, Female)", "US English, Female"),
    ("af_river", "River (US, Female)", "US English, Female"),
    ("am_adam", "Adam (US, Male)", "US English, Male"),
    ("am_echo", "Echo (US, Male)", "US English, Male"),
    ("am_eric", "Eric (US, Male)", "US English, Male"),
    ("am_liam", "Liam (US, Male)", "US English, Male"),
    ("am_onyx", "Onyx (US, Male)", "US English, Male"),
    ("am_santa", "Santa (US, Male)", "US English, Male"),
    ("bf_alice", "Alice (UK, Female)", "UK English, Female"),
    ("bf_isabella", "Isabella (UK, Female)", "UK English, Female"),
    ("bf_lily", "Lily (UK, Female)", "UK English, Female"),
    ("bm_daniel", "Daniel (UK, Male)", "UK English, Male"),
    ("bm_fable", "Fable (UK, Male)", "UK English, Male"),
    ("bm_lewis", "Lewis (UK, Male)", "UK English, Male"),
];

pub fn list_voices() -> Vec<SpeechVoice> {
    KOKORO_VOICES
        .iter()
        .map(|(id, name, detail)| SpeechVoice {
            id: (*id).to_owned(),
            name: (*name).to_owned(),
            detail: Some((*detail).to_owned()),
        })
        .collect()
}

struct Lexicon {
    exact: HashMap<String, String>,
    lower: HashMap<String, String>,
}

struct KokoroEngine {
    session: Session,
    tokens_input_name: String,
    speed_is_int: bool,
    voices: HashMap<String, Vec<[f32; STYLE_DIM]>>,
    us_lexicon: Lexicon,
    gb_lexicon: Lexicon,
}

static ENGINE: Mutex<Option<KokoroEngine>> = Mutex::new(None);

/// Drop the cached ONNX session & lexicons (e.g. after deleting/re-downloading).
pub fn reset_kokoro() {
    if let Ok(mut guard) = ENGINE.lock() {
        *guard = None;
    }
}

/// Exact Kokoro v1.0 IPA vocabulary from `onnx-community/Kokoro-82M-v1.0-ONNX/tokenizer.json`.
fn vocab_id(ch: char) -> Option<i64> {
    let ch = if ch == 'g' { '\u{0261}' } else { ch };
    let id = match ch {
        '$' => 0,
        ';' => 1,
        ':' => 2,
        ',' => 3,
        '.' => 4,
        '!' => 5,
        '?' => 6,
        '\u{2014}' => 9,  // —
        '\u{2026}' => 10, // …
        '"' => 11,
        '(' => 12,
        ')' => 13,
        '\u{201C}' => 14, // “
        '\u{201D}' => 15, // ”
        ' ' => 16,
        '\u{0303}' => 17,
        '\u{02A3}' => 18,
        '\u{02A5}' => 19,
        '\u{02A6}' => 20,
        '\u{02A8}' => 21,
        '\u{1D5D}' => 22,
        '\u{AB67}' => 23,
        'A' => 24,
        'I' => 25,
        'O' => 31,
        'Q' => 33,
        'S' => 35,
        'T' => 36,
        'W' => 39,
        'Y' => 41,
        '\u{1D4A}' => 42,
        'a' => 43,
        'b' => 44,
        'c' => 45,
        'd' => 46,
        'e' => 47,
        'f' => 48,
        'h' => 50,
        'i' => 51,
        'j' => 52,
        'k' => 53,
        'l' => 54,
        'm' => 55,
        'n' => 56,
        'o' => 57,
        'p' => 58,
        'q' => 59,
        'r' => 60,
        's' => 61,
        't' => 62,
        'u' => 63,
        'v' => 64,
        'w' => 65,
        'x' => 66,
        'y' => 67,
        'z' => 68,
        '\u{0251}' => 69,
        '\u{0250}' => 70,
        '\u{0252}' => 71,
        '\u{00E6}' => 72,
        '\u{03B2}' => 75,
        '\u{0254}' => 76,
        '\u{0255}' => 77,
        '\u{00E7}' => 78,
        '\u{0256}' => 80,
        '\u{00F0}' => 81,
        '\u{02A4}' => 82,
        '\u{0259}' => 83,
        '\u{025A}' => 85,
        '\u{025B}' => 86,
        '\u{025C}' => 87,
        '\u{025F}' => 90,
        '\u{0261}' => 92,
        '\u{0265}' => 99,
        '\u{0268}' => 101,
        '\u{026A}' => 102,
        '\u{029D}' => 103,
        '\u{026F}' => 110,
        '\u{0270}' => 111,
        '\u{014B}' => 112,
        '\u{0273}' => 113,
        '\u{0272}' => 114,
        '\u{0274}' => 115,
        '\u{00F8}' => 116,
        '\u{0278}' => 118,
        '\u{03B8}' => 119,
        '\u{0153}' => 120,
        '\u{0279}' => 123,
        '\u{027E}' => 125,
        '\u{027B}' => 126,
        '\u{0281}' => 128,
        '\u{027D}' => 129,
        '\u{0282}' => 130,
        '\u{0283}' => 131,
        '\u{0288}' => 132,
        '\u{02A7}' => 133,
        '\u{028A}' => 135,
        '\u{028B}' => 136,
        '\u{028C}' => 138,
        '\u{0263}' => 139,
        '\u{0264}' => 140,
        '\u{03C7}' => 142,
        '\u{028E}' => 143,
        '\u{0292}' => 147,
        '\u{0294}' => 148,
        '\u{02C8}' => 156,
        '\u{02CC}' => 157,
        '\u{02D0}' => 158,
        '\u{02B0}' => 162,
        '\u{02B2}' => 164,
        '\u{2193}' => 169,
        '\u{2192}' => 171,
        '\u{2197}' => 172,
        '\u{2198}' => 173,
        '\u{1D7B}' => 177,
        _ => return None,
    };
    Some(id)
}

fn parse_npy_f32_rows(bytes: &[u8]) -> Result<Vec<[f32; STYLE_DIM]>, String> {
    if bytes.len() < 10 || &bytes[0..6] != b"\x93NUMPY" {
        return Err("Invalid .npy voice header.".into());
    }
    let major = bytes[6];
    let (header_len, data_start): (usize, usize) = match major {
        1 => (u16::from_le_bytes([bytes[8], bytes[9]]) as usize, 10),
        2 | 3 => {
            if bytes.len() < 12 {
                return Err("Truncated .npy v2 voice header.".into());
            }
            (
                u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize,
                12,
            )
        }
        other => return Err(format!("Unsupported .npy version {other}.")),
    };
    let payload_start = data_start
        .checked_add(header_len)
        .filter(|&end| end <= bytes.len())
        .ok_or_else(|| "Corrupt .npy header length.".to_string())?;
    let payload = &bytes[payload_start..];
    let row_bytes = STYLE_DIM * 4;
    if payload.is_empty() || payload.len() % row_bytes != 0 {
        return Err(format!(
            "Unexpected voice embedding byte length ({}).",
            payload.len()
        ));
    }
    let mut rows = Vec::with_capacity(payload.len() / row_bytes);
    for chunk in payload.chunks_exact(row_bytes) {
        let mut row = [0.0f32; STYLE_DIM];
        for (dst, f_bytes) in row.iter_mut().zip(chunk.chunks_exact(4)) {
            *dst = f32::from_le_bytes([f_bytes[0], f_bytes[1], f_bytes[2], f_bytes[3]]);
        }
        rows.push(row);
    }
    Ok(rows)
}

fn load_voices_npz(path: &Path) -> Result<HashMap<String, Vec<[f32; STYLE_DIM]>>, String> {
    let file = File::open(path).map_err(|e| format!("Failed to open Kokoro voices: {e}"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("Invalid Kokoro voices archive: {e}"))?;
    let mut voices = HashMap::with_capacity(archive.len());
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Failed reading Kokoro voice entry: {e}"))?;
        let entry_name = entry
            .name()
            .map_err(|e| format!("Invalid Kokoro voice entry name: {e}"))?
            .into_owned();
        let Some(voice_id) = entry_name.strip_suffix(".npy").map(str::to_owned) else {
            continue;
        };
        let mut buf = Vec::with_capacity(entry.size() as usize);
        entry
            .read_to_end(&mut buf)
            .map_err(|e| format!("Failed reading voice {voice_id}: {e}"))?;
        let rows = parse_npy_f32_rows(&buf)?;
        voices.insert(voice_id, rows);
    }
    if voices.is_empty() {
        return Err("Kokoro voices archive contained no voices.".into());
    }
    Ok(voices)
}

fn parse_lexicon_json(raw: &str) -> Result<Lexicon, String> {
    let parsed: Value =
        serde_json::from_str(raw).map_err(|e| format!("Invalid Kokoro lexicon JSON: {e}"))?;
    let obj = parsed
        .as_object()
        .ok_or_else(|| "Kokoro lexicon is not a JSON object.".to_string())?;
    let mut exact = HashMap::with_capacity(obj.len());
    let mut lower = HashMap::with_capacity(obj.len());
    for (word, val) in obj {
        let pron = match val {
            Value::String(s) => Some(s.as_str()),
            Value::Object(map) => map
                .get("DEFAULT")
                .and_then(Value::as_str)
                .or_else(|| map.values().find_map(Value::as_str)),
            _ => None,
        };
        if let Some(p) = pron.filter(|p| !p.is_empty()) {
            exact.insert(word.clone(), p.to_owned());
            lower.entry(word.to_ascii_lowercase()).or_insert_with(|| p.to_owned());
        }
    }
    Ok(Lexicon { exact, lower })
}

fn load_lexicon(path: &Path) -> Result<Lexicon, String> {
    let text =
        std::fs::read_to_string(path).map_err(|e| format!("Failed to read Kokoro lexicon: {e}"))?;
    parse_lexicon_json(&text)
}

fn load_engine() -> Result<KokoroEngine, String> {
    ensure_ort_dylib()?;
    let dir = get_models_dir();
    let model_path = dir.join(KOKORO_FILES[0].1);
    let voices_path = dir.join(KOKORO_FILES[1].1);
    let us_path = dir.join(KOKORO_FILES[2].1);
    let gb_path = dir.join(KOKORO_FILES[3].1);

    let session = Session::builder()
        .map_err(|e| format!("ORT session builder failed: {e}"))?
        .with_optimization_level(GraphOptimizationLevel::Level3)
        .map_err(|e| format!("ORT optimization level failed: {e}"))?
        .commit_from_file(&model_path)
        .map_err(|e| format!("Failed to load Kokoro ONNX model: {e}"))?;

    let tokens_input_name = if session.inputs().iter().any(|i| i.name() == "input_ids") {
        "input_ids".to_owned()
    } else {
        "tokens".to_owned()
    };
    let speed_is_int = session
        .inputs()
        .iter()
        .find(|i| i.name() == "speed")
        .is_some_and(|outlet| {
            matches!(
                outlet.dtype().tensor_type(),
                Some(TensorElementType::Int32 | TensorElementType::Int64)
            )
        });

    let voices = load_voices_npz(&voices_path)?;
    let us_lexicon = load_lexicon(&us_path)?;
    let gb_lexicon = load_lexicon(&gb_path)?;

    Ok(KokoroEngine {
        session,
        tokens_input_name,
        speed_is_int,
        voices,
        us_lexicon,
        gb_lexicon,
    })
}

fn number_to_words(n: u64, out: &mut Vec<String>) {
    const ONES: [&str; 20] = [
        "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
        "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen",
        "eighteen", "nineteen",
    ];
    const TENS: [&str; 10] = [
        "", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
    ];

    if n < 20 {
        out.push(ONES[n as usize].to_owned());
        return;
    }
    if n < 100 {
        out.push(TENS[(n / 10) as usize].to_owned());
        if n % 10 != 0 {
            out.push(ONES[(n % 10) as usize].to_owned());
        }
        return;
    }
    if n < 1_000 {
        out.push(ONES[(n / 100) as usize].to_owned());
        out.push("hundred".to_owned());
        if n % 100 != 0 {
            number_to_words(n % 100, out);
        }
        return;
    }
    for (scale, name) in [(1_000_000_000, "billion"), (1_000_000, "million"), (1_000, "thousand")]
    {
        if n >= scale {
            number_to_words(n / scale, out);
            out.push(name.to_owned());
            if n % scale != 0 {
                number_to_words(n % scale, out);
            }
            return;
        }
    }
}

fn ordinal_word(n: u64) -> Vec<String> {
    let mut words = Vec::new();
    number_to_words(n, &mut words);
    if let Some(last) = words.last_mut() {
        *last = match last.as_str() {
            "one" => "first".into(),
            "two" => "second".into(),
            "three" => "third".into(),
            "five" => "fifth".into(),
            "eight" => "eighth".into(),
            "nine" => "ninth".into(),
            "twelve" => "twelfth".into(),
            s if s.ends_with('y') => format!("{}ieth", &s[..s.len() - 1]),
            s => format!("{s}th"),
        };
    }
    words
}

fn digit_words(digits: &str) -> Vec<String> {
    const DIGITS: [&str; 10] = [
        "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
    ];
    digits
        .bytes()
        .filter_map(|b| b.is_ascii_digit().then(|| DIGITS[(b - b'0') as usize].to_owned()))
        .collect()
}

fn speak_number_token(raw: &str) -> String {
    let clean: String = raw.chars().filter(|&c| c != ',').collect();
    if let Some(num_part) = clean
        .strip_suffix("st")
        .or_else(|| clean.strip_suffix("nd"))
        .or_else(|| clean.strip_suffix("rd"))
        .or_else(|| clean.strip_suffix("th"))
    {
        if !num_part.is_empty() && num_part.bytes().all(|b| b.is_ascii_digit()) {
            if let Ok(n) = num_part.parse::<u64>() {
                if n <= 999_999_999 {
                    return ordinal_word(n).join(" ");
                }
            }
        }
    }

    if let Some((whole, frac)) = clean.split_once('.') {
        let mut parts = Vec::new();
        if let Ok(w) = whole.parse::<u64>() {
            if w <= 999_999_999 {
                number_to_words(w, &mut parts);
            } else {
                parts.extend(digit_words(whole));
            }
        }
        parts.push("point".to_owned());
        parts.extend(digit_words(frac));
        return parts.join(" ");
    }

    if let Ok(n) = clean.parse::<u64>() {
        // Pronounce 4-digit years naturally (e.g. 1999 -> nineteen ninety nine, 2026 -> twenty twenty six).
        if clean.len() == 4 && (1900..=2099).contains(&n) && !(2000..=2009).contains(&n) {
            let mut parts = Vec::new();
            number_to_words(n / 100, &mut parts);
            let tail = n % 100;
            if tail == 0 {
                parts.push("hundred".to_owned());
            } else {
                if tail < 10 {
                    parts.push("oh".to_owned());
                }
                number_to_words(tail, &mut parts);
            }
            return parts.join(" ");
        }
        if n <= 999_999_999 {
            let mut parts = Vec::new();
            number_to_words(n, &mut parts);
            return parts.join(" ");
        }
        return digit_words(&clean).join(" ");
    }
    raw.to_owned()
}

fn normalize_text(text: &str) -> String {
    let mut pre = String::with_capacity(text.len() + 16);
    for ch in text.chars() {
        match ch {
            '\u{2018}' | '\u{2019}' | '\u{2032}' => pre.push('\''),
            '\u{201C}' => pre.push('“'),
            '\u{201D}' => pre.push('”'),
            '\u{2013}' => pre.push('-'),
            '\u{2014}' => pre.push_str(" — "),
            '&' => pre.push_str(" and "),
            '+' => pre.push_str(" plus "),
            '@' => pre.push_str(" at "),
            '=' => pre.push_str(" equals "),
            '/' => pre.push(' '),
            '\n' | '\r' | '\t' => pre.push(' '),
            _ => pre.push(ch),
        }
    }

    // Expand `$...`, `...%`, and standalone numbers/ordinals/decimals.
    let chars: Vec<char> = pre.chars().collect();
    let mut out = String::with_capacity(pre.len() + 32);
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '$' && i + 1 < chars.len() && chars[i + 1].is_ascii_digit() {
            i += 1;
            let start = i;
            while i < chars.len()
                && (chars[i].is_ascii_digit()
                    || ((chars[i] == '.' || chars[i] == ',')
                        && i + 1 < chars.len()
                        && chars[i + 1].is_ascii_digit()))
            {
                i += 1;
            }
            let num: String = chars[start..i].iter().filter(|&&c| c != ',').collect();
            if let Some((d_str, c_str)) = num.split_once('.') {
                let d: u64 = d_str.parse().unwrap_or(0);
                let mut words = Vec::new();
                number_to_words(d, &mut words);
                words.push(if d == 1 { "dollar" } else { "dollars" }.to_owned());
                let c_pad = format!("{:0<2}", &c_str[..c_str.len().min(2)]);
                let c: u64 = c_pad.parse().unwrap_or(0);
                if c > 0 {
                    words.push("and".to_owned());
                    number_to_words(c, &mut words);
                    words.push(if c == 1 { "cent" } else { "cents" }.to_owned());
                }
                out.push_str(&words.join(" "));
            } else {
                let d: u64 = num.parse().unwrap_or(0);
                let mut words = Vec::new();
                number_to_words(d, &mut words);
                words.push(if d == 1 { "dollar" } else { "dollars" }.to_owned());
                out.push_str(&words.join(" "));
            }
            continue;
        }
        if chars[i].is_ascii_digit() {
            let start = i;
            while i < chars.len()
                && (chars[i].is_ascii_digit()
                    || ((chars[i] == '.' || chars[i] == ',')
                        && i + 1 < chars.len()
                        && chars[i + 1].is_ascii_digit()))
            {
                i += 1;
            }
            // Check ordinal suffix (st/nd/rd/th).
            if i + 1 < chars.len()
                && matches!(
                    (chars[i].to_ascii_lowercase(), chars[i + 1].to_ascii_lowercase()),
                    ('s', 't') | ('n', 'd') | ('r', 'd') | ('t', 'h')
                )
                && (i + 2 == chars.len() || !chars[i + 2].is_ascii_alphabetic())
            {
                i += 2;
            }
            let num: String = chars[start..i].iter().collect();
            out.push_str(&speak_number_token(&num));
            if i < chars.len() && chars[i] == '%' {
                out.push_str(" percent");
                i += 1;
            }
            continue;
        }
        if chars[i] == '%' {
            out.push_str(" percent");
            i += 1;
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn letter_phoneme(ch: char) -> &'static str {
    match ch.to_ascii_uppercase() {
        'A' => "ˈA",
        'B' => "bˈi",
        'C' => "sˈi",
        'D' => "dˈi",
        'E' => "ˈi",
        'F' => "ˈɛf",
        'G' => "ʤˈi",
        'H' => "ˈAʧ",
        'I' => "ˈI",
        'J' => "ʤˈA",
        'K' => "kˈA",
        'L' => "ˈɛl",
        'M' => "ˈɛm",
        'N' => "ˈɛn",
        'O' => "ˈO",
        'P' => "pˈi",
        'Q' => "kjˈu",
        'R' => "ˈɑɹ",
        'S' => "ˈɛs",
        'T' => "tˈi",
        'U' => "jˈu",
        'V' => "vˈi",
        'W' => "dˈʌbᵊljˌu",
        'X' => "ˈɛks",
        'Y' => "wˈI",
        'Z' => "zˈi",
        _ => "",
    }
}

fn ends_with_sibilant(ipa: &str) -> bool {
    ipa.chars().next_back().is_some_and(|c| matches!(c, 's' | 'z' | 'ʃ' | 'ʒ' | 'ʧ' | 'ʤ'))
}

fn ends_with_voiceless(ipa: &str) -> bool {
    ipa.chars().next_back().is_some_and(|c| matches!(c, 'p' | 't' | 'k' | 'f' | 'θ' | 's' | 'ʃ' | 'ʧ'))
}

fn ends_with_alveolar_stop(ipa: &str) -> bool {
    ipa.chars().next_back().is_some_and(|c| matches!(c, 't' | 'd' | 'ɾ'))
}

/// Rule-based English G2P fallback for words absent from the Misaki lexicons.
fn fallback_english_g2p(word: &str, is_uk: bool) -> String {
    let lower = word.to_ascii_lowercase();
    let chars: Vec<char> = lower.chars().filter(|c| c.is_ascii_alphabetic()).collect();
    if chars.is_empty() {
        return String::new();
    }
    let r_coda = if is_uk { "" } else { "ɹ" };
    let silent_e = chars.len() > 2 && chars[chars.len() - 1] == 'e' && !matches!(chars[chars.len() - 2], 'a' | 'e' | 'i' | 'o' | 'u' | 'y');
    let end = if silent_e { chars.len() - 1 } else { chars.len() };
    let mut out = String::new();
    let mut i = 0;

    let starts = |idx: usize, pat: &str| -> bool {
        let p: Vec<char> = pat.chars().collect();
        idx + p.len() <= end && chars[idx..idx + p.len()] == p[..]
    };

    while i < end {
        if starts(i, "tion") {
            out.push_str("ʃən");
            i += 4;
        } else if starts(i, "sion") {
            out.push_str("ʒən");
            i += 4;
        } else if starts(i, "ough") {
            out.push_str("oʊ");
            i += 4;
        } else if starts(i, "tch") {
            out.push('ʧ');
            i += 3;
        } else if starts(i, "igh") {
            out.push('I');
            i += 3;
        } else if starts(i, "dge") {
            out.push('ʤ');
            i += 3;
        } else if starts(i, "ch") {
            out.push('ʧ');
            i += 2;
        } else if starts(i, "sh") {
            out.push('ʃ');
            i += 2;
        } else if starts(i, "th") {
            out.push('θ');
            i += 2;
        } else if starts(i, "ph") {
            out.push('f');
            i += 2;
        } else if starts(i, "wh") {
            out.push('w');
            i += 2;
        } else if starts(i, "ng") {
            out.push('ŋ');
            i += 2;
        } else if starts(i, "ck") {
            out.push('k');
            i += 2;
        } else if starts(i, "qu") {
            out.push_str("kw");
            i += 2;
        } else if starts(i, "ee") || starts(i, "ea") {
            out.push('i');
            i += 2;
        } else if starts(i, "oo") {
            out.push('u');
            i += 2;
        } else if starts(i, "ou") || starts(i, "ow") {
            out.push('W');
            i += 2;
        } else if starts(i, "oi") || starts(i, "oy") {
            out.push('Y');
            i += 2;
        } else if starts(i, "ai") || starts(i, "ay") {
            out.push('A');
            i += 2;
        } else if starts(i, "au") || starts(i, "aw") {
            out.push('ɔ');
            i += 2;
        } else if starts(i, "oa") {
            out.push('O');
            i += 2;
        } else if starts(i, "ie") {
            out.push('i');
            i += 2;
        } else if starts(i, "ar") {
            out.push('ɑ');
            out.push_str(r_coda);
            i += 2;
        } else if starts(i, "er") || starts(i, "ir") || starts(i, "ur") {
            out.push('ɜ');
            out.push_str(r_coda);
            i += 2;
        } else if starts(i, "or") {
            out.push('ɔ');
            out.push_str(r_coda);
            i += 2;
        } else {
            let c = chars[i];
            let next = chars.get(i + 1).copied();
            let long_by_silent_e = silent_e && i + 2 == end;
            match c {
                'a' => out.push(if long_by_silent_e { 'A' } else { 'æ' }),
                'e' => out.push(if long_by_silent_e { 'i' } else { 'ɛ' }),
                'i' => out.push(if long_by_silent_e { 'I' } else { 'ɪ' }),
                'o' => out.push(if long_by_silent_e { 'O' } else { 'ɑ' }),
                'u' => out.push(if long_by_silent_e { 'u' } else { 'ʌ' }),
                'y' => out.push(if i == 0 { 'j' } else { 'i' }),
                'c' => out.push(if matches!(next, Some('e' | 'i' | 'y')) { 's' } else { 'k' }),
                'g' => out.push(if matches!(next, Some('e' | 'i' | 'y')) { 'ʤ' } else { 'ɡ' }),
                'j' => out.push('ʤ'),
                'q' => out.push('k'),
                'r' => out.push('ɹ'),
                'x' => out.push_str("ks"),
                'b' | 'd' | 'f' | 'h' | 'k' | 'l' | 'm' | 'n' | 'p' | 's' | 't' | 'v' | 'w' | 'z' => {
                    // Collapse simple doubled consonants (e.g. "tt" -> "t").
                    if next == Some(c) {
                        i += 1;
                    }
                    out.push(c);
                }
                _ => {}
            }
            i += 1;
        }
    }
    out
}

fn lookup_lexicon<'a>(lex: &'a Lexicon, alt: &'a Lexicon, word: &str) -> Option<&'a str> {
    lex.exact
        .get(word)
        .or_else(|| lex.lower.get(&word.to_ascii_lowercase()))
        .or_else(|| alt.exact.get(word))
        .or_else(|| alt.lower.get(&word.to_ascii_lowercase()))
        .map(String::as_str)
}

fn phonemize_word(word: &str, primary: &Lexicon, fallback: &Lexicon, is_uk: bool) -> String {
    if word.is_empty() {
        return String::new();
    }
    if let Some(p) = lookup_lexicon(primary, fallback, word) {
        return p.to_owned();
    }

    // Handle hyphenated compounds recursively.
    if word.contains('-') {
        let parts: Vec<String> = word
            .split('-')
            .filter(|part| !part.is_empty())
            .map(|part| phonemize_word(part, primary, fallback, is_uk))
            .filter(|p| !p.is_empty())
            .collect();
        if !parts.is_empty() {
            return parts.join(" ");
        }
    }

    // Contractions / possessives.
    for (suffix, tag) in [
        ("'s", "s"),
        ("n't", "nt"),
        ("'re", "re"),
        ("'ve", "ve"),
        ("'ll", "ll"),
        ("'d", "d"),
        ("'m", "m"),
    ] {
        if let Some(stem) = word.strip_suffix(suffix).or_else(|| word.strip_suffix(&suffix.to_ascii_uppercase())) {
            if !stem.is_empty() {
                let stem_ipa = phonemize_word(stem, primary, fallback, is_uk);
                let tail = match tag {
                    "s" => {
                        if ends_with_sibilant(&stem_ipa) {
                            "ɪz"
                        } else if ends_with_voiceless(&stem_ipa) {
                            "s"
                        } else {
                            "z"
                        }
                    }
                    "nt" => "nt",
                    "re" => if is_uk { "ə" } else { "əɹ" },
                    "ve" => "v",
                    "ll" => "l",
                    "d" => if ends_with_voiceless(&stem_ipa) { "t" } else { "d" },
                    "m" => "m",
                    _ => "",
                };
                return format!("{stem_ipa}{tail}");
            }
        }
    }

    let lower = word.to_ascii_lowercase();
    // Morphological suffix stripping against lexicon stems.
    if let Some(stem) = lower.strip_suffix("ing") {
        for cand in [stem.to_owned(), format!("{stem}e")] {
            if let Some(base) = lookup_lexicon(primary, fallback, &cand) {
                return format!("{base}ɪŋ");
            }
        }
    }
    if let Some(stem) = lower.strip_suffix("ly") {
        if let Some(base) = lookup_lexicon(primary, fallback, stem) {
            return format!("{base}li");
        }
    }
    if let Some(stem) = lower.strip_suffix("ed") {
        for cand in [stem.to_owned(), format!("{stem}e")] {
            if let Some(base) = lookup_lexicon(primary, fallback, &cand) {
                let tail = if ends_with_alveolar_stop(base) {
                    "ɪd"
                } else if ends_with_voiceless(base) {
                    "t"
                } else {
                    "d"
                };
                return format!("{base}{tail}");
            }
        }
    }
    if let Some(stem) = lower.strip_suffix("es") {
        if let Some(base) = lookup_lexicon(primary, fallback, stem) {
            let tail = if ends_with_sibilant(base) { "ɪz" } else if ends_with_voiceless(base) { "s" } else { "z" };
            return format!("{base}{tail}");
        }
    }
    if let Some(stem) = lower.strip_suffix('s') {
        if let Some(base) = lookup_lexicon(primary, fallback, stem) {
            let tail = if ends_with_sibilant(base) { "ɪz" } else if ends_with_voiceless(base) { "s" } else { "z" };
            return format!("{base}{tail}");
        }
    }
    if let Some(stem) = lower.strip_suffix("er") {
        for cand in [stem.to_owned(), format!("{stem}e")] {
            if let Some(base) = lookup_lexicon(primary, fallback, &cand) {
                return format!("{base}{}", if is_uk { "ə" } else { "əɹ" });
            }
        }
    }
    if let Some(stem) = lower.strip_suffix("est") {
        for cand in [stem.to_owned(), format!("{stem}e")] {
            if let Some(base) = lookup_lexicon(primary, fallback, &cand) {
                return format!("{base}ɪst");
            }
        }
    }

    // Short all-caps acronyms (2-5 letters) not found in the lexicon.
    if (2..=5).contains(&word.len()) && word.chars().all(|c| c.is_ascii_uppercase()) {
        return word.chars().map(letter_phoneme).collect();
    }

    fallback_english_g2p(word, is_uk)
}

fn is_kokoro_punct(ch: char) -> bool {
    matches!(ch, ';' | ':' | ',' | '.' | '!' | '?' | '—' | '…' | '"' | '(' | ')' | '“' | '”')
}

fn text_to_phonemes(text: &str, primary: &Lexicon, fallback: &Lexicon, is_uk: bool) -> String {
    let normalized = normalize_text(text);
    let mut out = String::new();
    let mut word = String::new();

    let flush_word = |buf: &mut String, dest: &mut String| {
        if buf.is_empty() {
            return;
        }
        let trimmed = buf.trim_matches('\'');
        let ipa = phonemize_word(trimmed, primary, fallback, is_uk);
        if !ipa.is_empty() {
            if !dest.is_empty() && !dest.ends_with(' ') && !dest.ends_with('(') && !dest.ends_with('“') {
                dest.push(' ');
            }
            dest.push_str(&ipa);
        }
        buf.clear();
    };

    for ch in normalized.chars() {
        if ch.is_ascii_alphanumeric() || ch == '\'' || ch == '-' {
            word.push(ch);
        } else {
            flush_word(&mut word, &mut out);
            if is_kokoro_punct(ch) {
                out.push(ch);
            } else if ch.is_whitespace() && !out.is_empty() && !out.ends_with(' ') {
                out.push(' ');
            }
        }
    }
    flush_word(&mut word, &mut out);
    out.trim().to_owned()
}

fn encode_phonemes(phonemes: &str) -> Vec<i64> {
    phonemes.chars().filter_map(vocab_id).collect()
}

fn chunk_tokens(tokens: &[i64]) -> Vec<Vec<i64>> {
    if tokens.is_empty() {
        return Vec::new();
    }
    if tokens.len() <= MAX_TOKENS_PER_CHUNK {
        return vec![tokens.to_vec()];
    }
    let mut chunks = Vec::new();
    let mut start = 0;
    while start < tokens.len() {
        let hard_end = (start + MAX_TOKENS_PER_CHUNK).min(tokens.len());
        if hard_end == tokens.len() {
            chunks.push(tokens[start..hard_end].to_vec());
            break;
        }
        let min_break = start + MAX_TOKENS_PER_CHUNK / 3;
        let punct_break = (min_break..hard_end)
            .rev()
            .find(|&idx| matches!(tokens[idx], 1..=6 | 9 | 10));
        let space_break = (min_break..hard_end)
            .rev()
            .find(|&idx| tokens[idx] == 16);
        let split_at = punct_break
            .map(|idx| idx + 1)
            .or_else(|| space_break.map(|idx| idx + 1))
            .unwrap_or(hard_end);
        let slice: Vec<i64> = tokens[start..split_at]
            .iter()
            .copied()
            .skip_while(|&id| id == 16)
            .collect();
        if !slice.is_empty() {
            chunks.push(slice);
        }
        start = split_at;
    }
    chunks
}

fn encode_wav_24khz_mono(samples: &[f32]) -> Result<Vec<u8>, String> {
    let data_bytes = u32::try_from(samples.len() * 2)
        .map_err(|_| "Kokoro audio is too long.".to_string())?;
    let mut wav = Vec::with_capacity(44 + data_bytes as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(data_bytes + 36).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&1u16.to_le_bytes()); // Mono
    wav.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
    wav.extend_from_slice(&(SAMPLE_RATE * 2).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());
    for &sample in samples {
        let clamped = sample.clamp(-1.0, 1.0);
        let pcm = (clamped * 32767.0).round() as i16;
        wav.extend_from_slice(&pcm.to_le_bytes());
    }
    Ok(wav)
}

fn synthesize_blocking(voice: &str, text: &str) -> Result<SpeechAudio, String> {
    let mut guard = ENGINE
        .lock()
        .map_err(|_| "Kokoro engine lock poisoned.".to_string())?;
    if guard.is_none() {
        *guard = Some(load_engine()?);
    }
    let engine = guard.as_mut().expect("Kokoro engine loaded");

    let is_uk = voice.starts_with('b');
    let (primary, fallback) = if is_uk {
        (&engine.gb_lexicon, &engine.us_lexicon)
    } else {
        (&engine.us_lexicon, &engine.gb_lexicon)
    };
    let phonemes = text_to_phonemes(text, primary, fallback, is_uk);
    let token_ids = encode_phonemes(&phonemes);
    if token_ids.is_empty() {
        return Err("Nothing speakable to read with Kokoro.".into());
    }

    let style_rows = engine
        .voices
        .get(voice)
        .ok_or_else(|| format!("Unknown Kokoro voice '{voice}'."))?;
    let chunks = chunk_tokens(&token_ids);
    let mut pcm: Vec<f32> = Vec::new();

    for (idx, chunk) in chunks.iter().enumerate() {
        let len = chunk.len();
        let mut padded = Vec::with_capacity(len + 2);
        padded.push(0i64);
        padded.extend_from_slice(chunk);
        padded.push(0i64);

        let style_row = &style_rows[len.min(style_rows.len().saturating_sub(1))];
        let tokens_tensor = Tensor::from_array(([1usize, padded.len()], padded))
            .map_err(|e| format!("Kokoro tokens tensor failed: {e}"))?;
        let style_tensor = Tensor::from_array(([1usize, STYLE_DIM], style_row.to_vec()))
            .map_err(|e| format!("Kokoro style tensor failed: {e}"))?;

        let outputs = if engine.speed_is_int {
            let speed_tensor = Tensor::from_array(([1usize], vec![1i32]))
                .map_err(|e| format!("Kokoro speed tensor failed: {e}"))?;
            engine
                .session
                .run(ort::inputs![
                    engine.tokens_input_name.as_str() => tokens_tensor,
                    "style" => style_tensor,
                    "speed" => speed_tensor,
                ])
                .map_err(|e| format!("Kokoro inference failed: {e}"))?
        } else {
            let speed_tensor = Tensor::from_array(([1usize], vec![1.0f32]))
                .map_err(|e| format!("Kokoro speed tensor failed: {e}"))?;
            engine
                .session
                .run(ort::inputs![
                    engine.tokens_input_name.as_str() => tokens_tensor,
                    "style" => style_tensor,
                    "speed" => speed_tensor,
                ])
                .map_err(|e| format!("Kokoro inference failed: {e}"))?
        };

        let (_, audio_data) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("Kokoro audio extraction failed: {e}"))?;
        if idx > 0 && !pcm.is_empty() {
            pcm.resize(pcm.len() + INTER_CHUNK_SILENCE_SAMPLES, 0.0);
        }
        pcm.extend_from_slice(audio_data);
    }

    if pcm.is_empty() {
        return Err("Kokoro produced empty audio.".into());
    }
    let wav = encode_wav_24khz_mono(&pcm)?;
    Ok(SpeechAudio {
        audio: STANDARD.encode(wav),
        mime_type: "audio/wav".into(),
    })
}

pub async fn speak(voice: &str, text: &str) -> Result<SpeechAudio, String> {
    let dir = get_models_dir();
    for (_, filename, _) in KOKORO_FILES {
        let p = dir.join(filename);
        if !p.exists() || p.metadata().map(|m| m.len() == 0).unwrap_or(true) {
            return Err(
                "Kokoro is not downloaded yet. Download it under Settings > Voice > Read aloud."
                    .into(),
            );
        }
    }
    let voice = voice.trim().to_owned();
    let text = text.trim().to_owned();
    tokio::task::spawn_blocking(move || synthesize_blocking(&voice, &text))
        .await
        .map_err(|e| format!("Kokoro synthesis task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_npy_v1_and_v2_float32_rows() {
        let mut v1 = Vec::from(*b"\x93NUMPY\x01\x00");
        let hdr = b"{'descr': '<f4', 'fortran_order': False, 'shape': (2, 256), }        ";
        v1.extend_from_slice(&(hdr.len() as u16).to_le_bytes());
        v1.extend_from_slice(hdr);
        for row in 0..2 {
            for col in 0..STYLE_DIM {
                let val = (row * 1000 + col) as f32;
                v1.extend_from_slice(&val.to_le_bytes());
            }
        }
        let rows = parse_npy_f32_rows(&v1).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0][1], 1.0);
        assert_eq!(rows[1][5], 1005.0);

        let mut v2 = Vec::from(*b"\x93NUMPY\x02\x00");
        v2.extend_from_slice(&(hdr.len() as u32).to_le_bytes());
        v2.extend_from_slice(hdr);
        for col in 0..STYLE_DIM {
            v2.extend_from_slice(&(col as f32).to_le_bytes());
        }
        let rows2 = parse_npy_f32_rows(&v2).unwrap();
        assert_eq!(rows2.len(), 1);
        assert_eq!(rows2[0][255], 255.0);
    }

    #[test]
    fn parses_misaki_lexicon_strings_and_default_objects() {
        let json = r#"{
            "Hello": "həlˈO",
            "read": { "DEFAULT": "ɹˈid", "VERB": "ɹˈɛd" },
            "skip": { "NOUN": null }
        }"#;
        let lex = parse_lexicon_json(json).unwrap();
        assert_eq!(lex.exact.get("Hello").map(String::as_str), Some("həlˈO"));
        assert_eq!(lex.lower.get("hello").map(String::as_str), Some("həlˈO"));
        assert_eq!(lex.exact.get("read").map(String::as_str), Some("ɹˈid"));
        assert!(!lex.exact.contains_key("skip"));
    }

    #[test]
    fn g2p_normalizes_numbers_and_maps_all_phonemes_to_vocab() {
        let lex = parse_lexicon_json(
            r#"{
                "hello": "həlˈO",
                "world": "wˈɜɹld",
                "twenty": "twˈɛnti",
                "six": "sˈɪks",
                "dollars": "dˈɑləɹz",
                "and": "ænd",
                "fifty": "fˈɪfti",
                "cents": "sˈɛnts",
                "first": "fˈɜɹst",
                "test": "tˈɛst"
            }"#,
        )
        .unwrap();
        let phonemes = text_to_phonemes("Hello, $26.50 in 2026! 1st test's zzz.", &lex, &lex, false);
        assert!(!phonemes.is_empty());
        let ids = encode_phonemes(&phonemes);
        assert!(!ids.is_empty());
        // Every non-zero phoneme char produced by G2P should be representable in vocab.
        for ch in phonemes.chars() {
            assert!(vocab_id(ch).is_some(), "unmapped char '{ch}' in '{phonemes}'");
        }
    }

    #[test]
    fn encodes_24khz_mono_wav_header() {
        let wav = encode_wav_24khz_mono(&[0.0, 1.0, -1.0]).unwrap();
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(u32::from_le_bytes([wav[24], wav[25], wav[26], wav[27]]), 24_000);
        assert_eq!(i16::from_le_bytes([wav[44], wav[45]]), 0);
        assert_eq!(i16::from_le_bytes([wav[46], wav[47]]), 32767);
        assert_eq!(i16::from_le_bytes([wav[48], wav[49]]), -32767);
    }
}
