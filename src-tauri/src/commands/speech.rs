//! Cloud speech for Read aloud and opt-in agent completion announcements.
//! Keys stay in the backend.

use super::secrets::{
    media_api_key, redact_secrets, safe_request_error, shared_http_client, VERCEL_AI_BASE_URL,
    VERCEL_MODELS_URL, VERCEL_PROTOCOL_VERSION,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;

const OPENAI_SPEECH_URL: &str = "https://api.openai.com/v1/audio/speech";
const OPENAI_SPEECH_MODEL: &str = "gpt-4o-mini-tts";
const ELEVENLABS_URL: &str = "https://api.elevenlabs.io/v1";
const ELEVENLABS_MODEL: &str = "eleven_multilingual_v2";
const MINIMAX_URL: &str = "https://api.minimax.io/v1";
const MINIMAX_MODEL: &str = "speech-2.8-turbo";
const OPENROUTER_SPEECH_URL: &str = "https://openrouter.ai/api/v1/audio/speech";
const XAI_TTS_URL: &str = "https://api.x.ai/v1/tts";
const FISH_URL: &str = "https://api.fish.audio";
/// The Fish Audio engine Spacron uses until the user picks another.
const FISH_MODEL: &str = "s2.1-pro";
/// Display names, and the list shown when Fish Audio's live one (see
/// `fish_live_models`) cannot be read.
const FISH_MODELS: &[(&str, &str)] = &[
    ("s2.1-pro", "S2.1 Pro"),
    ("s3-pro", "S3 Pro"),
    ("s2-pro", "S2 Pro"),
    ("drama-3", "Drama 3 (expressive)"),
    ("s1", "S1"),
    ("s3-pro-free", "S3 Pro (free tier)"),
    ("s2.1-pro-free", "S2.1 Pro (free tier)"),
];

/// One request's worth of text. The frontend splits longer replies into
/// sentence-sized pieces well under this, so it is a backstop, not a limit
/// anybody should meet (OpenAI accepts 4,096 characters).
pub(crate) const MAX_SPEECH_CHARS: usize = 4_000;

/// Delivery the OpenAI model is asked for. `gpt-4o-mini-tts` reads free-text
/// instructions; this is what makes it sound like a person reading to you
/// rather than an announcer.
const OPENAI_DELIVERY: &str = "Read this like a friendly, articulate person explaining something to a colleague: natural pace, warm and conversational, with the small pauses and intonation of real speech. Do not sound like an announcer or read punctuation aloud.";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechAudio {
    /// Base64 audio; a JSON number array would be ~4x the size over IPC.
    pub audio: String,
    pub mime_type: String,
}

#[derive(Serialize)]
pub struct SpeechVoice {
    pub id: String,
    pub name: String,
    pub detail: Option<String>,
}

#[derive(Serialize)]
pub struct SpeechModel {
    id: String,
    name: String,
    voices: Vec<String>,
}

fn voice_id_is_safe(voice: &str) -> bool {
    !voice.is_empty() && voice.len() <= 64 && voice.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn speech_model_id_is_safe(id: &str) -> bool {
    !id.is_empty() && id.len() <= 160 && id.bytes().all(|c| {
        c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.' | b'/' | b':')
    })
}

async fn failure(provider: &str, response: reqwest::Response) -> String {
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    let preview = redact_secrets(&body.chars().take(240).collect::<String>());
    match status.as_u16() {
        401 | 403 if provider == "Vercel AI Gateway" => {
            format!("{provider} rejected the key ({status}). Check it in Settings > AI Providers.")
        }
        401 | 403 => format!("{provider} rejected the key ({status}). Check it in Settings > Voice > Read aloud."),
        429 => format!("{provider} is rate limiting or out of credit ({status}): {preview}"),
        _ => format!("{provider} could not read this aloud ({status}): {preview}"),
    }
}

/// Speak `text` with `provider`'s `voice`, returning the audio to play.
#[spacron_rpc_macro::spacron_command]
pub async fn read_aloud_speak(
    provider: String,
    model: Option<String>,
    voice: String,
    text: String,
    base_url: Option<String>,
) -> Result<SpeechAudio, String> {
    let text: String = text.trim().chars().take(MAX_SPEECH_CHARS).collect();
    if text.is_empty() {
        return Err("Nothing to read.".into());
    }
    // Only ElevenLabs interpolates the voice into a URL. MiniMax and
    // OpenRouter allow IDs containing spaces, parentheses or colons.
    let local = matches!(provider.as_str(), "ollama" | "lmstudio" | "local");
    if (!local && provider != "vercel" && voice.trim().is_empty()) || voice.len() > 256 || voice.chars().any(char::is_control)
        || (provider == "elevenlabs" && !voice_id_is_safe(&voice))
    {
        return Err("Invalid voice.".into());
    }
    let model = model.as_deref().filter(|id| !id.is_empty());
    if model.is_some_and(|id| !speech_model_id_is_safe(id)) {
        return Err("Invalid speech model.".into());
    }
    if provider == "edge" {
        return crate::commands::edge_tts::speak(&voice, &text).await;
    }
    if provider == "kokoro" {
        return crate::commands::kokoro::speak(&voice, &text).await;
    }
    if local {
        return local_speech(&provider, base_url.as_deref(), model, &voice, &text).await;
    }
    let client = shared_http_client(Duration::from_secs(60))?;
    let (vendor, request) = match provider.as_str() {
        "groq" => ("Groq", client
            .post("https://api.groq.com/openai/v1/audio/speech")
            .bearer_auth(media_api_key("groq")?)
            .json(&json!({ "model": model.unwrap_or("canopylabs/orpheus-v1-english"), "input": text, "voice": voice, "response_format": "wav" }))),
        "google" => {
            let selected = model.unwrap_or("gemini-3.8-flash-tts");
            if selected.starts_with("gemini-3.8-") {
                ("Gemini", client.post("https://generativelanguage.googleapis.com/v1beta/interactions")
                    .header("x-goog-api-key", media_api_key("google")?)
                    .json(&json!({ "model": selected,
                        "input": [{ "type": "user_input", "content": [{ "type": "text", "text": text }] }],
                        "response_format": { "type": "audio" },
                        "generation_config": { "speech_config": [{ "voice": voice }] }
                    })))
            } else {
                ("Gemini", client.post(format!("https://generativelanguage.googleapis.com/v1beta/models/{selected}:generateContent"))
                    .header("x-goog-api-key", media_api_key("google")?)
                    .json(&json!({
                        "contents": [{ "parts": [{ "text": text }] }],
                        "generationConfig": { "responseModalities": ["AUDIO"],
                            "speechConfig": { "voiceConfig": { "prebuiltVoiceConfig": { "voiceName": voice } } }
                        }
                    })))
            }
        },
        "openai" => {
            let selected = model.unwrap_or(OPENAI_SPEECH_MODEL);
            let mut body = json!({ "model": selected, "input": text, "voice": voice, "response_format": "mp3" });
            if selected.starts_with("gpt-4o-mini-tts") { body["instructions"] = json!(OPENAI_DELIVERY); }
            ("OpenAI", client
            .post(OPENAI_SPEECH_URL)
            .bearer_auth(media_api_key("openai")?)
            .json(&body))
        },
        "elevenlabs" => {
            let model = model.unwrap_or(ELEVENLABS_MODEL);
            let mut body = json!({
                "text": text,
                "model_id": model,
            });
            if matches!(model, ELEVENLABS_MODEL | "eleven_flash_v2_5" | "eleven_turbo_v2_5") {
                body["voice_settings"] = json!({
                    "stability": 0.45, "similarity_boost": 0.8, "style": 0.15, "use_speaker_boost": true
                });
            }
            ("ElevenLabs", client
                .post(format!("{ELEVENLABS_URL}/text-to-speech/{voice}?output_format=mp3_44100_128"))
                .header("xi-api-key", media_api_key("elevenlabs")?)
                .json(&body))
        }
        "minimax" => ("MiniMax", client
            .post(format!("{MINIMAX_URL}/t2a_v2"))
            .bearer_auth(media_api_key("minimax")?)
            .json(&json!({
                "model": model.unwrap_or(MINIMAX_MODEL),
                "text": text,
                "stream": false,
                "language_boost": "auto",
                "output_format": "hex",
                "voice_setting": { "voice_id": voice },
                "audio_setting": { "format": "mp3" },
            }))),
        "vercel" => {
            let model = model.ok_or("Choose a Vercel AI Gateway speech model in Settings > Voice.")?;
            let mut body = json!({ "text": text });
            if !voice.trim().is_empty() {
                body["voice"] = json!(voice.trim());
            }
            ("Vercel AI Gateway", client
                .post(format!("{VERCEL_AI_BASE_URL}/speech-model"))
                .bearer_auth(media_api_key("vercel")?)
                .header("ai-gateway-protocol-version", VERCEL_PROTOCOL_VERSION)
                .header("ai-speech-model-specification-version", "4")
                .header("ai-model-id", model)
                .json(&body))
        }
        "openrouter" => ("OpenRouter", client
            .post(OPENROUTER_SPEECH_URL)
            .bearer_auth(media_api_key("openrouter")?)
            .json(&json!({
                "model": model.ok_or("Choose an OpenRouter speech model in Settings > Voice.")?,
                "input": text,
                "voice": voice,
                "response_format": "mp3",
            }))),
        "xai" => ("xAI", client
            .post(XAI_TTS_URL)
            .bearer_auth(media_api_key("xai")?)
            .json(&json!({ "text": text, "voice_id": voice, "language": "auto" }))),
        "fish" => {
            let mut body = json!({ "text": text, "format": "mp3", "normalize": true });
            // "default" means no voice model: Fish then reads in its own voice.
            if voice != "default" {
                body["reference_id"] = json!(voice);
            }
            ("Fish Audio", client
                .post(format!("{FISH_URL}/v1/tts"))
                .bearer_auth(media_api_key("fish")?)
                .header("model", model.unwrap_or(FISH_MODEL))
                .json(&body))
        }
        _ => return Err("Unknown read-aloud provider.".into()),
    };
    let response = request.send().await
        .map_err(|err| safe_request_error(&format!("Could not reach {vendor}"), err))?;
    if !response.status().is_success() {
        return Err(failure(vendor, response).await);
    }
    if provider == "vercel" {
        let payload: Value = response.json().await.map_err(|_| "Vercel AI Gateway returned unreadable audio.")?;
        return vercel_speech_audio(&payload);
    }
    let audio = if provider == "google" {
        let payload: Value = response.json().await.map_err(|_| "Gemini returned unreadable audio.")?;
        gemini_speech_audio(&payload)?
    } else if provider == "minimax" {
        let payload: Value = response.json().await.map_err(|_| "MiniMax returned unreadable audio.")?;
        check_minimax_status(&payload)?;
        let hex = payload["data"]["audio"].as_str().ok_or("MiniMax returned no audio.")?;
        STANDARD.encode(decode_minimax_audio(hex)?)
    } else {
        if !response.headers().get(reqwest::header::CONTENT_TYPE)
            .and_then(|header| header.to_str().ok())
            .is_some_and(|mime| mime.starts_with("audio/") || mime.starts_with("application/octet-stream"))
        {
            return Err(format!("{vendor} returned a response without audio."));
        }
        let bytes = response.bytes().await.map_err(|err| format!("Could not read the audio: {err}"))?;
        if bytes.is_empty() {
            return Err(format!("{vendor} returned no audio."));
        }
        STANDARD.encode(bytes)
    };
    Ok(SpeechAudio { audio, mime_type: if provider == "groq" || provider == "google" { "audio/wav" } else { "audio/mpeg" }.into() })
}

fn vercel_speech_audio(payload: &Value) -> Result<SpeechAudio, String> {
    let audio = payload["audio"].as_str().filter(|audio| !audio.is_empty())
        .ok_or("Vercel AI Gateway returned no audio.")?;
    let bytes = STANDARD.decode(audio).map_err(|_| "Vercel AI Gateway returned invalid audio.")?;
    let mime_type = match bytes.as_slice() {
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'A', b'V', b'E', ..] => "audio/wav",
        [b'O', b'g', b'g', b'S', ..] => "audio/ogg",
        [b'f', b'L', b'a', b'C', ..] => "audio/flac",
        [_, _, _, _, b'f', b't', b'y', b'p', ..] => "audio/mp4",
        [b'I', b'D', b'3', ..] => "audio/mpeg",
        [0xff, sync, ..] if sync & 0xe0 == 0xe0 => "audio/mpeg",
        _ => return Err("Vercel AI Gateway returned an unsupported audio format.".into()),
    };
    Ok(SpeechAudio { audio: audio.into(), mime_type: mime_type.into() })
}

fn local_speech_url(raw: &str) -> Result<reqwest::Url, String> {
    let error = "Enter a localhost speech server URL in Settings > Voice.";
    let mut url = reqwest::Url::parse(raw.trim()).map_err(|_| error)?;
    let loopback = match url.host() {
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        Some(url::Host::Domain("localhost")) => true,
        _ => false,
    };
    if !loopback || !matches!(url.scheme(), "http" | "https") || !url.username().is_empty()
        || url.password().is_some() || url.query().is_some() || url.fragment().is_some()
    {
        return Err(error.into());
    }
    if !matches!(url.path().trim_end_matches('/'), "" | "/v1" | "/v1/audio/speech") {
        return Err(error.into());
    }
    url.set_path("/v1/audio/speech");
    Ok(url)
}

fn local_speech_defaults(provider: &str) -> Option<(&'static str, &'static str, &'static str, &'static str)> {
    Some(match provider {
        "ollama" => ("Ollama", "http://127.0.0.1:11434/v1", "phonon", "pcm"),
        "lmstudio" => ("LM Studio speech bridge", "http://127.0.0.1:8880/v1", "tts-1", "wav"),
        "local" => ("Local speech server", "", "tts-1", "wav"),
        _ => return None,
    })
}

fn local_speech_client(timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none())
        .timeout(timeout).build().map_err(|_| "Could not start the local speech client.".into())
}

async fn local_speech(provider: &str, base_url: Option<&str>, model: Option<&str>, voice: &str, text: &str) -> Result<SpeechAudio, String> {
    let (vendor, default_url, default_model, format) = local_speech_defaults(provider).ok_or("Unknown local speech engine.")?;
    let url = local_speech_url(base_url.unwrap_or(default_url))?;
    let mut body = json!({ "model": model.unwrap_or(default_model), "input": text, "response_format": format });
    if !voice.trim().is_empty() {
        body["voice"] = json!(voice.trim());
    }
    let client = local_speech_client(Duration::from_secs(120))?;
    let mut response = client.post(url).json(&body).send().await
        .map_err(|err| safe_request_error(&format!("Could not reach {vendor}"), err))?;
    if matches!(response.status().as_u16(), 404 | 405) {
        return Err(format!("{vendor} did not find the speech endpoint or model. Check the speech server and model in Settings > Voice."));
    }
    if !response.status().is_success() {
        return Err(failure(vendor, response).await);
    }
    let content_type = response.headers().get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok()).unwrap_or_default();
    if !(content_type.starts_with("audio/") || content_type.starts_with("application/octet-stream")) {
        return Err(format!("{vendor} returned a response without audio."));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "Could not read local speech audio.")? {
        if bytes.len() + chunk.len() > 64 * 1024 * 1024 {
            return Err("Local speech audio exceeded 64 MB.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let audio = if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE".as_slice()) && bytes.len() > 44 {
        STANDARD.encode(bytes)
    } else if format == "pcm" && !bytes.is_empty() && bytes.len() % 2 == 0 {
        encode_pcm_wav(&bytes, 24000)?
    } else {
        return Err(format!("{vendor} returned unsupported or empty audio. Expected WAV."));
    };
    Ok(SpeechAudio { audio, mime_type: "audio/wav".into() })
}

fn gemini_speech_audio(payload: &Value) -> Result<String, String> {
    if let Some(parts) = payload["candidates"][0]["content"]["parts"].as_array() {
        let audio = parts.iter().find_map(|part| part.get("inlineData")).ok_or("Gemini returned no audio.")?;
        let bytes = STANDARD.decode(audio["data"].as_str().ok_or("Gemini returned no audio data.")?)
            .map_err(|_| "Gemini returned invalid audio.")?;
        if bytes.is_empty() { return Err("Gemini returned empty audio.".into()); }
        if bytes.starts_with(b"RIFF") { return Ok(STANDARD.encode(bytes)); }
        let mime = audio["mimeType"].as_str().unwrap_or_default();
        if !mime.starts_with("audio/L16") && !mime.starts_with("audio/pcm") { return Err("Gemini returned unsupported audio.".into()); }
        let rate = mime.split(';').find_map(|part| part.trim().strip_prefix("rate=").and_then(|rate| rate.parse::<u32>().ok())).unwrap_or(24000);
        if !(8000..=96000).contains(&rate) { return Err("Gemini returned an invalid sample rate.".into()); }
        return encode_pcm_wav(&bytes, rate);
    }

    let audio = payload["steps"].as_array().into_iter().flatten()
        .filter(|step| step["type"] == "model_output")
        .flat_map(|step| step["content"].as_array().into_iter().flatten())
        .filter(|part| part["type"] == "audio")
        .last().ok_or("Gemini returned no audio.")?;
    let data = audio["data"].as_str().filter(|value| !value.is_empty()).ok_or("Gemini returned empty audio.")?;
    let bytes = STANDARD.decode(data).map_err(|_| "Gemini returned invalid audio.")?;
    if !bytes.starts_with(b"RIFF") || bytes.get(8..12) != Some(b"WAVE".as_slice()) {
        return Err("Gemini returned an unsupported audio format; expected WAV.".into());
    }
    Ok(data.to_owned())
}

fn encode_pcm_wav(bytes: &[u8], rate: u32) -> Result<String, String> {
    let size = u32::try_from(bytes.len()).ok().filter(|size| *size <= u32::MAX - 36).ok_or("Speech audio is too large.")?;
    let mut wav = Vec::with_capacity(bytes.len() + 44);
    wav.extend_from_slice(b"RIFF"); wav.extend_from_slice(&(size + 36).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt "); wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes()); wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&rate.to_le_bytes()); wav.extend_from_slice(&(rate * 2).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes()); wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data"); wav.extend_from_slice(&size.to_le_bytes()); wav.extend_from_slice(bytes);
    Ok(STANDARD.encode(wav))
}

fn check_minimax_status(payload: &Value) -> Result<(), String> {
    match payload["base_resp"]["status_code"].as_i64() {
        Some(0) => Ok(()),
        Some(code) => {
            let message = payload["base_resp"]["status_msg"].as_str().unwrap_or("Request failed");
            let preview = redact_secrets(&message.chars().take(240).collect::<String>());
            Err(format!("MiniMax rejected the request ({code}): {preview}"))
        }
        None => Err("MiniMax returned an unreadable response.".into()),
    }
}

fn decode_minimax_audio(hex: &str) -> Result<Vec<u8>, String> {
    if hex.is_empty() || hex.len() % 2 != 0 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("MiniMax returned invalid MP3 data.".into());
    }
    (0..hex.len()).step_by(2)
        .map(|index| u8::from_str_radix(&hex[index..index + 2], 16)
            .map_err(|_| "MiniMax returned invalid MP3 data.".into()))
        .collect()
}

/// Account voices from providers with a voice list endpoint.
#[spacron_rpc_macro::spacron_command]
pub async fn read_aloud_voices(provider: String) -> Result<Vec<SpeechVoice>, String> {
    if provider == "kokoro" {
        return Ok(crate::commands::kokoro::list_voices());
    }
    let client = shared_http_client(Duration::from_secs(20))?;
    if provider == "edge" {
        return crate::commands::edge_tts::list_voices(&client).await;
    }
    if provider == "fish" {
        return fish_voices(&client).await;
    }
    if provider == "google-live" {
        return google_live_voices(&client).await;
    }
    let (vendor, request) = match provider.as_str() {
        "openai" => return Ok(preset_voices(&["alloy", "ash", "ballad", "cedar", "coral", "echo", "fable", "marin", "nova", "onyx", "sage", "shimmer", "verse"])),
        "google" => return Ok(preset_voices(&["Kore", "Puck", "Charon", "Fenrir", "Aoede"])),
        "groq" => return Ok(preset_voices(&["troy", "hannah", "austin"])),
        "elevenlabs" => ("ElevenLabs", client.get(format!("{ELEVENLABS_URL}/voices"))
            .header("xi-api-key", media_api_key("elevenlabs")?)),
        "minimax" => ("MiniMax", client.post(format!("{MINIMAX_URL}/get_voice"))
            .bearer_auth(media_api_key("minimax")?)
            .json(&json!({ "voice_type": "all" }))),
        "xai" => ("xAI", client.get(format!("{XAI_TTS_URL}/voices"))
            .bearer_auth(media_api_key("xai")?)),
        _ => return Ok(Vec::new()),
    };
    let response = request.send().await
        .map_err(|err| safe_request_error(&format!("Could not reach {vendor}"), err))?;
    if !response.status().is_success() {
        return Err(failure(vendor, response).await);
    }
    let payload: Value = response.json().await.map_err(|_| format!("{vendor} returned an unreadable voice list."))?;
    if provider == "minimax" {
        check_minimax_status(&payload)?;
        return Ok(["system_voice", "voice_cloning", "voice_generation"].iter()
            .filter_map(|field| payload[*field].as_array()).flatten()
            .filter_map(|voice| catalog_voice(voice, "voice_name"))
            .collect());
    }
    if provider == "xai" {
        return Ok(payload["voices"].as_array().into_iter().flatten()
            .filter_map(|voice| catalog_voice(voice, "name")).collect());
    }
    let voices = payload
        .get("voices")
        .and_then(|v| v.as_array())
        .map(|list| {
            list.iter()
                .filter_map(|voice| {
                    let id = voice.get("voice_id")?.as_str()?.to_string();
                    if !voice_id_is_safe(&id) {
                        return None;
                    }
                    let name = voice.get("name").and_then(|n| n.as_str()).unwrap_or(&id).to_string();
                    let labels = voice.get("labels");
                    let detail = ["accent", "gender", "description"]
                        .iter()
                        .filter_map(|field| labels.and_then(|l| l.get(*field)).and_then(|v| v.as_str()))
                        .filter(|value| !value.is_empty())
                        .collect::<Vec<_>>()
                        .join(", ");
                    Some(SpeechVoice { id, name, detail: (!detail.is_empty()).then_some(detail) })
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(voices)
}

fn preset_voices(ids: &[&str]) -> Vec<SpeechVoice> {
    ids.iter().map(|id| SpeechVoice { id: (*id).into(), name: (*id).into(), detail: None }).collect()
}

/// Fish Audio calls voices "models": the account's own first, then popular
/// public ones, so a new account still has something to pick.
async fn fish_voices(client: &reqwest::Client) -> Result<Vec<SpeechVoice>, String> {
    let key = media_api_key("fish")?;
    let mut voices = vec![SpeechVoice { id: "default".into(), name: "Fish default voice".into(), detail: None }];
    for (query, detail) in [("page_size=50&self=true", "your voice"), ("page_size=40&sort_by=task_count", "popular")] {
        let response = client
            .get(format!("{FISH_URL}/model?{query}"))
            .bearer_auth(&key)
            .send()
            .await
            .map_err(|err| safe_request_error("Could not reach Fish Audio", err))?;
        if !response.status().is_success() {
            return Err(failure("Fish Audio", response).await);
        }
        let payload: Value = response.json().await.map_err(|_| "Fish Audio returned an unreadable voice list.")?;
        for voice in fish_catalog_voices(&payload, detail) {
            if !voices.iter().any(|v| v.id == voice.id) {
                voices.push(voice);
            }
        }
    }
    Ok(voices)
}

fn fish_catalog_voices(payload: &Value, detail: &str) -> Vec<SpeechVoice> {
    payload["items"].as_array().into_iter().flatten().filter_map(|item| {
        let id = item["_id"].as_str()?.to_owned();
        if !voice_id_is_safe(&id) {
            return None;
        }
        let name = item["title"].as_str().filter(|t| !t.trim().is_empty()).unwrap_or(&id).to_owned();
        Some(SpeechVoice { id, name, detail: Some(detail.to_owned()) })
    }).collect()
}

/// List Fish Audio's engines, each carrying the voices it can read with, so the
/// Voice list follows the chosen model. Fetching the voices also verifies the
/// key. Fish documents no per-engine voice restriction, so every engine gets the
/// account's voices plus the popular public ones. The engines are live; the
/// built-in list only stands in when Fish's schema cannot be read.
async fn fish_speech_models(client: &reqwest::Client) -> Result<Vec<SpeechModel>, String> {
    let (voices, live) = tokio::join!(fish_voices(client), fish_live_models(client, "/v1/tts"));
    let voices: Vec<String> = voices?.into_iter().map(|v| v.id).collect();
    let ids = live.unwrap_or_else(|_| FISH_MODELS.iter().map(|(id, _)| (*id).to_string()).collect());
    Ok(ids.into_iter().map(|id| SpeechModel { name: fish_model_name(&id), id, voices: voices.clone() }).collect())
}

/// Fish Audio has no model-list endpoint, but its public API schema names every
/// model a route accepts today in that route's `model` header.
pub(crate) async fn fish_live_models(client: &reqwest::Client, route: &str) -> Result<Vec<String>, String> {
    let schema: Value = client
        .get(format!("{FISH_URL}/openapi.json"))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|err| safe_request_error("Could not load Fish Audio models", err))?
        .json()
        .await
        .map_err(|_| "Fish Audio returned an unreadable model list.")?;
    let models = fish_schema_models(&schema, route);
    if models.is_empty() {
        return Err("Fish Audio returned no models.".into());
    }
    Ok(models)
}

fn fish_schema_models(schema: &Value, route: &str) -> Vec<String> {
    schema["paths"][route]["post"]["parameters"].as_array().into_iter().flatten()
        .filter(|parameter| parameter["name"] == "model")
        .flat_map(|parameter| parameter["schema"]["enum"].as_array().into_iter().flatten())
        .filter_map(Value::as_str)
        .filter(|id| speech_model_id_is_safe(id))
        .map(str::to_string)
        .collect()
}

/// `s3-pro-free` → `S3 Pro Free`, unless a nicer name is on file.
pub(crate) fn fish_model_name(id: &str) -> String {
    if let Some((_, name)) = FISH_MODELS.iter().find(|(known, _)| *known == id) {
        return (*name).to_string();
    }
    id.split('-').map(|word| {
        let mut chars = word.chars();
        chars.next().map(|first| first.to_uppercase().chain(chars).collect::<String>()).unwrap_or_default()
    }).collect::<Vec<_>>().join(" ")
}

async fn google_live_voices(client: &reqwest::Client) -> Result<Vec<SpeechVoice>, String> {
    let key = media_api_key("google")?;
    let mut request = client.get("https://generativelanguage.googleapis.com/v1beta/voices")
        .header("x-goog-api-key", &key)
        .query(&[("type", "prebuilt")]);
    let mut voices = Vec::new();
    let mut page_tokens = std::collections::HashSet::new();
    loop {
        let response = request.send().await
            .map_err(|err| safe_request_error("Could not reach Gemini Live", err))?;
        if !response.status().is_success() {
            return Err(failure("Gemini Live", response).await);
        }
        let payload: Value = response.json().await.map_err(|_| "Gemini Live returned an unreadable voice list.")?;
        voices.extend(payload["voices"].as_array().into_iter().flatten().filter_map(|voice| {
            let id = voice["voiceName"].as_str()
                .or_else(|| voice["name"].as_str().map(|name| name.trim_start_matches("voices/")))?;
            let label = voice["displayName"].as_str().unwrap_or(id);
            Some(SpeechVoice { id: id.into(), name: label.into(), detail: None })
        }));
        let Some(token) = payload["nextPageToken"].as_str().filter(|token| !token.is_empty()) else {
            return Ok(voices);
        };
        if !page_tokens.insert(token.to_owned()) {
            return Err("Gemini Live returned a repeated voice catalog page.".into());
        }
        request = client.get("https://generativelanguage.googleapis.com/v1beta/voices")
            .header("x-goog-api-key", &key)
            .query(&[("type", "prebuilt"), ("pageToken", token)]);
    }
}

fn catalog_voice(voice: &Value, name_field: &str) -> Option<SpeechVoice> {
    let id = voice["voice_id"].as_str()?.to_owned();
    let name = voice[name_field].as_str().unwrap_or(&id).to_owned();
    let detail = voice["gender"].as_str().filter(|value| !value.trim().is_empty()).map(str::to_owned);
    Some(SpeechVoice { id, name, detail })
}

/// Discover text-to-speech models using the provider's stored credential.
#[spacron_rpc_macro::spacron_command]
pub async fn read_aloud_provider_models(provider: String, base_url: Option<String>) -> Result<Vec<SpeechModel>, String> {
    if let Some((vendor, default_url, _, _)) = local_speech_defaults(&provider) {
        return local_speech_models(&provider, vendor, base_url.as_deref().unwrap_or(default_url)).await;
    }
    let client = shared_http_client(Duration::from_secs(20))?;
    let (vendor, request) = match provider.as_str() {
        "openai" => ("OpenAI", client.get("https://api.openai.com/v1/models")
            .bearer_auth(media_api_key("openai")?)),
        "groq" => ("Groq", client.get("https://api.groq.com/openai/v1/models")
            .bearer_auth(media_api_key("groq")?)),
        "google" => return google_speech_models(&client).await,
        "vercel" => ("Vercel AI Gateway", client.get(VERCEL_MODELS_URL)
            .bearer_auth(media_api_key("vercel")?)),
        "fish" => return fish_speech_models(&client).await,
        "elevenlabs" => ("ElevenLabs", client.get(format!("{ELEVENLABS_URL}/models"))
            .header("xi-api-key", media_api_key("elevenlabs")?)),
        "minimax" => ("MiniMax", client.get(format!("{MINIMAX_URL}/models"))
            .bearer_auth(media_api_key("minimax")?)),
        _ => return Err("Unsupported speech model catalog.".into()),
    };
    let payload: Value = request
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|err| safe_request_error(&format!("Could not load {vendor} speech models"), err))?
        .json()
        .await
        .map_err(|_| format!("{vendor} returned an unreadable model list."))?;
    if provider == "vercel" {
        let models = payload["data"].as_array().ok_or("Vercel AI Gateway returned no model list.")?;
        return Ok(models.iter().filter_map(vercel_speech_model).collect());
    }
    if provider == "openai" || provider == "groq" {
        let models = payload["data"].as_array().ok_or("Provider returned no model list.")?;
        return Ok(models.iter().filter_map(|model| named_speech_model(&provider, model)).collect());
    }
    if provider == "minimax" {
        let models = payload["data"].as_array().ok_or("MiniMax returned no model list.")?;
        return Ok(models.iter().filter_map(minimax_speech_model).collect());
    }
    let models = payload.as_array().ok_or("ElevenLabs returned no model list.")?;
    Ok(models.iter().filter_map(elevenlabs_speech_model).collect())
}

async fn local_speech_models(provider: &str, vendor: &str, base_url: &str) -> Result<Vec<SpeechModel>, String> {
    use futures_util::{stream, StreamExt};

    let client = local_speech_client(Duration::from_secs(5))?;
    let mut url = local_speech_url(base_url)?;
    url.set_path("/v1/models");
    let payload: Value = client.get(url.clone()).send().await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|err| safe_request_error(&format!("Could not load {vendor} speech models"), err))?
        .json().await.map_err(|_| format!("{vendor} returned an unreadable model list."))?;
    let mut models: Vec<_> = payload["data"].as_array().ok_or("Speech server returned no model list.")?
        .iter().filter_map(|entry| {
            let id = entry["id"].as_str().filter(|id| speech_model_id_is_safe(id))?;
            Some(SpeechModel { id: id.into(), name: entry["name"].as_str().unwrap_or(id).into(), voices: Vec::new() })
        }).collect();
    models.sort_by(|a, b| a.id.cmp(&b.id));
    models.dedup_by(|a, b| a.id == b.id);
    if provider != "ollama" {
        return Ok(models);
    }

    url.set_path("/api/show");
    Ok(stream::iter(models).map(|model| {
        let request = client.post(url.clone()).json(&json!({ "model": &model.id }));
        async move {
            let info: Value = request.send().await.ok()?.error_for_status().ok()?.json().await.ok()?;
            info["capabilities"].as_array()?.iter().any(|capability| capability.as_str() == Some("speech")).then_some(model)
        }
    }).buffered(6).filter_map(std::future::ready).collect().await)
}

fn vercel_speech_model(model: &Value) -> Option<SpeechModel> {
    let id = model["id"].as_str()?;
    if model["type"].as_str() != Some("speech") || !speech_model_id_is_safe(id) {
        return None;
    }
    if model["tags"].as_array().is_some_and(|tags| {
        tags.iter().any(|tag| matches!(tag.as_str(), Some("music" | "sound-effects")))
    }) {
        return None;
    }
    Some(SpeechModel {
        id: id.into(),
        name: model["name"].as_str().unwrap_or(id).into(),
        voices: Vec::new(),
    })
}

fn named_speech_model(provider: &str, model: &Value) -> Option<SpeechModel> {
    let id = model["id"].as_str().or_else(|| model["name"].as_str())?.trim_start_matches("models/");
    let supported = match provider {
        "openai" => id.starts_with("tts-1") || id.starts_with("gpt-4o-mini-tts"),
        "groq" => id.starts_with("canopylabs/orpheus-"),
        "google" => id.starts_with("gemini-") && id.contains("tts"),
        _ => false,
    };
    if !supported || !speech_model_id_is_safe(id) { return None; }
    Some(SpeechModel { id: id.into(), name: model["displayName"].as_str().unwrap_or(id).into(), voices: Vec::new() })
}

async fn google_speech_models(client: &reqwest::Client) -> Result<Vec<SpeechModel>, String> {
    let key = media_api_key("google")?;
    let mut token = String::new();
    let mut seen = std::collections::HashSet::new();
    let mut models = Vec::new();
    loop {
        let mut request = client.get("https://generativelanguage.googleapis.com/v1beta/models")
            .header("x-goog-api-key", &key).query(&[("pageSize", "1000")]);
        if !token.is_empty() { request = request.query(&[("pageToken", &token)]); }
        let response = request.send().await.map_err(|err| safe_request_error("Could not load Gemini speech models", err))?;
        if !response.status().is_success() { return Err(failure("Gemini", response).await); }
        let payload: Value = response.json().await.map_err(|_| "Gemini returned an unreadable model list.")?;
        let page = payload["models"].as_array().ok_or("Gemini returned no model list.")?;
        models.extend(page.iter().filter_map(|model| named_speech_model("google", model)));
        token = payload["nextPageToken"].as_str().unwrap_or_default().to_owned();
        if token.is_empty() { break; }
        if !seen.insert(token.clone()) { return Err("Gemini repeated a model-list page token.".into()); }
    }
    Ok(models)
}

fn minimax_speech_model(model: &Value) -> Option<SpeechModel> {
    let id = model["id"].as_str()?;
    if !id.starts_with("speech-") || !speech_model_id_is_safe(id) {
        return None;
    }
    Some(SpeechModel { id: id.into(), name: id.into(), voices: Vec::new() })
}

fn elevenlabs_speech_model(model: &Value) -> Option<SpeechModel> {
    let id = model["model_id"].as_str()?;
    if model["can_do_text_to_speech"].as_bool() != Some(true) || !speech_model_id_is_safe(id) {
        return None;
    }
    Some(SpeechModel {
        id: id.into(),
        name: model["name"].as_str().unwrap_or(id).into(),
        voices: Vec::new(),
    })
}

/// OpenRouter's public catalog includes format and voice support per model.
#[spacron_rpc_macro::spacron_command]
pub async fn read_aloud_openrouter_models() -> Result<Vec<SpeechModel>, String> {
    let client = shared_http_client(Duration::from_secs(20))?;
    let response = client.get(format!("{OPENROUTER_SPEECH_URL}/models"))
        .send().await.map_err(|err| safe_request_error("Could not reach OpenRouter", err))?;
    if !response.status().is_success() {
        return Err(failure("OpenRouter", response).await);
    }
    let payload: Value = response.json().await.map_err(|_| "OpenRouter returned an unreadable model list.")?;
    let models = payload["data"].as_array().ok_or("OpenRouter returned no speech model list.")?;
    Ok(models.iter().filter_map(openrouter_mp3_model).collect())
}

fn openrouter_mp3_model(model: &Value) -> Option<SpeechModel> {
    let id = model["id"].as_str()?;
    let speech = model["output_modalities"].as_array()?.iter().find(|entry| entry["type"] == "speech")?;
    let parameters = &speech["supported_parameters"];
    if !parameters["response_format"]["values"].as_array()?.iter().any(|format| format == "mp3") {
        return None;
    }
    let voices: Vec<String> = parameters["voice"]["values"].as_array()?.iter()
        .filter_map(Value::as_str).map(str::to_owned).collect();
    if voices.is_empty() {
        return None;
    }
    Some(SpeechModel { id: id.into(), name: model["name"].as_str().unwrap_or(id).into(), voices })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vercel_catalog_only_lists_models_that_can_read_text() {
        let speech = json!({ "id": "google/gemini-tts", "type": "speech", "name": "Gemini TTS" });
        assert_eq!(vercel_speech_model(&speech).unwrap().name, "Gemini TTS");
        for entry in [
            json!({ "id": "example/realtime", "type": "realtime" }),
            json!({ "id": "example/music", "type": "speech", "tags": ["music"] }),
            json!({ "id": "example/sfx", "type": "speech", "tags": ["sound-effects"] }),
        ] {
            assert!(vercel_speech_model(&entry).is_none());
        }
    }

    #[test]
    fn vercel_speech_preserves_the_model_audio_format() {
        for (bytes, mime) in [
            (b"RIFF\x00\x00\x00\x00WAVE".as_slice(), "audio/wav"),
            (b"ID3\x03".as_slice(), "audio/mpeg"),
        ] {
            let audio = STANDARD.encode(bytes);
            let parsed = vercel_speech_audio(&json!({ "audio": audio })).unwrap();
            assert_eq!(parsed.mime_type, mime);
            assert_eq!(parsed.audio, audio);
        }
        assert!(vercel_speech_audio(&json!({ "audio": "%%%" })).is_err());
    }

    #[test]
    fn only_loopback_speech_endpoints_are_accepted() {
        assert_eq!(
            local_speech_url("http://localhost:9001/v1/").unwrap().as_str(),
            "http://localhost:9001/v1/audio/speech"
        );
        assert!(local_speech_url("http://[::1]:9001/v1/audio/speech").is_ok());
        assert!(local_speech_url("https://example.com/v1").is_err());
        assert!(local_speech_url("http://localhost:9001/other").is_err());
        assert!(local_speech_url("http://user@localhost:9001").is_err());
    }

    #[tokio::test]
    async fn ollama_pcm_is_returned_as_a_complete_wav() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/v1", listener.local_addr().unwrap());
        let app = axum::Router::new().route("/v1/audio/speech", axum::routing::post(
            |axum::Json(body): axum::Json<Value>| async move {
                assert_eq!(body, json!({"model": "phonon", "input": "Hello", "response_format": "pcm"}));
                ([(axum::http::header::CONTENT_TYPE, "audio/pcm")], vec![1u8, 0, 2, 0])
            },
        ));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let audio = read_aloud_speak("ollama".into(), None, String::new(), "Hello".into(), Some(url)).await.unwrap();
        server.abort();
        let bytes = STANDARD.decode(audio.audio).unwrap();
        assert_eq!(audio.mime_type, "audio/wav");
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(&bytes[40..], &[4, 0, 0, 0, 1, 0, 2, 0]);
    }

    #[tokio::test]
    async fn local_voice_picker_filters_ollama_to_speech_models() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/v1", listener.local_addr().unwrap());
        let app = axum::Router::new()
            .route("/v1/models", axum::routing::get(|| async {
                axum::Json(json!({"data": [{"id": "chat:latest"}, {"id": "phonon:latest"}]}))
            }))
            .route("/api/show", axum::routing::post(|axum::Json(body): axum::Json<Value>| async move {
                let capability = if body["model"] == "phonon:latest" { "speech" } else { "completion" };
                axum::Json(json!({"capabilities": [capability]}))
            }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let models = read_aloud_provider_models("ollama".into(), Some(url.clone())).await.unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "phonon:latest");
        let bridge_models = read_aloud_provider_models("lmstudio".into(), Some(url)).await.unwrap();
        assert_eq!(bridge_models.len(), 2);
        server.abort();
    }

    #[test]
    fn discovered_speech_models_exclude_chat_and_transcription() {
        assert!(named_speech_model("openai", &json!({"id": "tts-1-hd"})).is_some());
        assert!(named_speech_model("openai", &json!({"id": "whisper-1"})).is_none());
        assert!(named_speech_model("groq", &json!({"id": "canopylabs/orpheus-arabic-saudi"})).is_some());
        assert!(named_speech_model("groq", &json!({"id": "llama-3.3-70b-versatile"})).is_none());
        let google = named_speech_model("google", &json!({"name": "models/gemini-2.5-flash-preview-tts"})).unwrap();
        assert_eq!(google.id, "gemini-2.5-flash-preview-tts");
        assert!(named_speech_model("google", &json!({"name": "models/gemini-2.5-flash"})).is_none());
    }

    #[test]
    fn legacy_gemini_audio_gets_a_playable_wav_header() {
        let pcm = STANDARD.encode([0u8, 1, 2, 3]);
        let audio = gemini_speech_audio(&json!({"candidates": [{"content": {"parts": [{"inlineData": {"mimeType": "audio/L16;codec=pcm;rate=24000", "data": pcm}}]}}]})).unwrap();
        let wav = STANDARD.decode(audio).unwrap();
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(&wav[44..], &[0, 1, 2, 3]);
    }

    #[test]
    fn gemini_audio_requires_a_wav_model_output() {
        let wav = STANDARD.encode(b"RIFF0000WAVEdata");
        let payload = json!({"steps": [{"type": "model_output", "content": [{"type": "audio", "data": wav}]}]});
        assert_eq!(gemini_speech_audio(&payload).unwrap(), wav);
        assert!(gemini_speech_audio(&json!({"steps": []})).is_err());
        assert!(gemini_speech_audio(&json!({"steps": [{"type": "model_output", "content": [{"type": "audio", "data": "bad"}]}]})).is_err());
    }


    #[test]
    fn fish_models_come_from_the_route_schema() {
        let schema = json!({ "paths": { "/v1/tts": { "post": { "parameters": [
            { "name": "authorization", "schema": { "enum": ["nope"] } },
            { "name": "model", "schema": { "enum": ["s2.1-pro", "s9-ultra", "bad id"] } },
        ] } } } });
        assert_eq!(fish_schema_models(&schema, "/v1/tts"), ["s2.1-pro", "s9-ultra"]);
        assert!(fish_schema_models(&schema, "/v1/asr").is_empty());
        assert_eq!(fish_model_name("s9-ultra"), "S9 Ultra");
    }

    #[test]
    fn fish_catalog_reads_ids_and_titles_and_skips_unsafe_ids() {
        let voices = fish_catalog_voices(&json!({ "items": [
            { "_id": "abc123", "title": "Narrator" },
            { "_id": "../bad", "title": "Bad" },
            { "_id": "def456", "title": "" },
        ] }), "popular");
        assert_eq!(voices.len(), 2);
        assert_eq!(voices[0].name, "Narrator");
        assert_eq!(voices[1].name, "def456");
    }

    #[test]
    fn voice_ids_are_path_safe() {
        assert!(voice_id_is_safe("21m00Tcm4TlvDq8ikWAM"));
        assert!(voice_id_is_safe("marin"));
        assert!(!voice_id_is_safe("../voices"));
        assert!(!voice_id_is_safe("a?b=c"));
        assert!(!voice_id_is_safe(""));
    }

    #[test]
    fn minimax_mp3_is_hex_and_failed_requests_can_return_http_200() {
        assert_eq!(decode_minimax_audio("494433").unwrap(), b"ID3");
        assert!(decode_minimax_audio("0").is_err());
        assert!(decode_minimax_audio("é").is_err());
        assert!(check_minimax_status(&json!({ "base_resp": { "status_code": 0 } })).is_ok());
        assert!(check_minimax_status(&json!({ "base_resp": { "status_code": 1004 } })).is_err());
    }

    #[test]
    fn openrouter_catalog_keeps_voices_for_models_that_can_play_as_mp3() {
        let mut model = json!({
            "id": "microsoft/mai-voice-2.1",
            "name": "MAI Voice",
            "output_modalities": [{
                "type": "speech",
                "supported_parameters": {
                    "voice": { "values": ["en-US-Harper:MAI-Voice-2.1"] },
                    "response_format": { "values": ["mp3", "pcm"] }
                }
            }]
        });
        let parsed = openrouter_mp3_model(&model).unwrap();
        assert_eq!(parsed.voices, ["en-US-Harper:MAI-Voice-2.1"]);
        model["output_modalities"][0]["supported_parameters"]["response_format"]["values"] = json!(["pcm"]);
        assert!(openrouter_mp3_model(&model).is_none());
    }

    #[test]
    fn elevenlabs_catalog_only_includes_speech_models() {
        let model = json!({
            "model_id": "eleven_v3",
            "name": "Eleven v3",
            "can_do_text_to_speech": true,
        });
        let parsed = elevenlabs_speech_model(&model).unwrap();
        assert_eq!(parsed.id, "eleven_v3");
        assert_eq!(parsed.name, "Eleven v3");
        assert!(elevenlabs_speech_model(&json!({
            "model_id": "scribe_v2",
            "can_do_text_to_speech": false,
        })).is_none());
    }

    #[test]
    fn minimax_catalog_excludes_text_and_media_models() {
        assert!(minimax_speech_model(&json!({ "id": "MiniMax-M3" })).is_none());
        assert!(minimax_speech_model(&json!({ "id": "MiniMax-H3" })).is_none());
        assert_eq!(
            minimax_speech_model(&json!({ "id": "speech-2.8-turbo" })).unwrap().id,
            "speech-2.8-turbo",
        );
    }
}
