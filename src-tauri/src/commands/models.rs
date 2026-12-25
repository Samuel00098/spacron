use std::path::{Path, PathBuf};
use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{OnceLock, Mutex, Arc};
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use serde::{Serialize, Deserialize};
use crate::rpc::HostHandle;
use futures_util::StreamExt;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
    pub category: String, // "stt" | "tts"
    pub size: String,
    pub description: String,
    pub url: String,
    pub filename: String,
    pub downloaded: bool,
    /// Actual total bytes on disk once downloaded (sum of all files for
    /// multi-file models). `None` when the model isn't fully downloaded.
    #[serde(default)]
    pub downloaded_size_bytes: Option<u64>,
}

#[derive(Clone, Serialize)]
pub struct DownloadProgressPayload {
    pub model_id: String,
    pub progress: f64,
    pub bytes_downloaded: u64,
    pub total_bytes: Option<u64>,
    pub phase: String, // "main" | "voices" | "done"
}

#[derive(Clone, Serialize)]
pub struct DownloadErrorPayload {
    pub model_id: String,
    pub error: String,
}

static ACTIVE_DOWNLOADS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
/// Track active download `AbortHandle`s so the frontend can cancel mid-download.
static ACTIVE_CANCEL_TOKENS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();

fn active_downloads() -> &'static Mutex<HashSet<String>> {
    ACTIVE_DOWNLOADS.get_or_init(|| Mutex::new(HashSet::new()))
}

fn active_cancel_tokens() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    ACTIVE_CANCEL_TOKENS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn get_models_dir() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("spacron")
        .join("models")
}

// Parakeet ships as a set of ONNX files (encoder + decoder/joint + tokenizer +
// mel preprocessor) rather than a single weight file. The first entry is the
// "main" file used by the generic single-file plumbing; the rest are fetched
// alongside it. (url, local filename, progress phase).
//
// The URLs name a fixed commit, never `main`: the author re-exports these files
// in place, and a new export can't match the digests in `MODEL_SHA256`, so every
// download would run to the end and then be thrown away. Move the commit and the
// digests together, after checking the new files still transcribe.
const PARAKEET_FILES: &[(&str, &str, &str)] = &[
    (
        "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/96a516af41686ac16739edcdf3f3292d8cab5789/encoder-model.int8.onnx",
        "parakeet-encoder.int8.onnx",
        "main",
    ),
    (
        "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/96a516af41686ac16739edcdf3f3292d8cab5789/decoder_joint-model.int8.onnx",
        "parakeet-decoder.int8.onnx",
        "decoder",
    ),
    (
        "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/96a516af41686ac16739edcdf3f3292d8cab5789/vocab.txt",
        "parakeet-vocab.txt",
        "tokenizer",
    ),
    (
        "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/96a516af41686ac16739edcdf3f3292d8cab5789/nemo128.onnx",
        "parakeet-preprocessor.onnx",
        "preprocessor",
    ),
];

/// Kokoro 82M local TTS files: quantized ONNX model, voice embeddings (.npz),
/// and Apache-2.0 Misaki US/UK English lexicons (no GPL espeak-ng needed).
pub(crate) const KOKORO_FILES: &[(&str, &str, &str)] = &[
    (
        "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.int8.onnx",
        "kokoro-v1.0.int8.onnx",
        "main",
    ),
    (
        "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin",
        "kokoro-voices-v1.0.bin",
        "voices",
    ),
    (
        "https://raw.githubusercontent.com/hexgrad/misaki/main/misaki/data/us_gold.json",
        "kokoro-us-gold.json",
        "lexicon",
    ),
    (
        "https://raw.githubusercontent.com/hexgrad/misaki/main/misaki/data/gb_gold.json",
        "kokoro-gb-gold.json",
        "lexicon",
    ),
];

/// Expected SHA-256 of every model file we download, keyed by its on-disk file
/// name. Pinned from the upstream HuggingFace repos (an LFS file's `oid` *is* its
/// SHA-256; the non-LFS `vocab.txt` was hashed directly). Every completed
/// download is verified against this before being moved into place, so a
/// compromised, hijacked, or MITM'd upstream can't deliver a poisoned model that
/// the native ONNX / whisper runtimes would then parse and execute. To add a
/// model, pin its digest here too — files without an entry are downloaded but
/// not integrity-checked.
const MODEL_SHA256: &[(&str, &str)] = &[
    // Whisper — ggerganov/whisper.cpp
    ("ggml-tiny.en.bin", "921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f"),
    ("ggml-base.en.bin", "a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002"),
    ("ggml-small.en.bin", "c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d"),
    ("ggml-large-v3-turbo-q5_0.bin", "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2"),
    ("ggml-large-v3-turbo.bin", "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69"),
    // Parakeet — istupakov/parakeet-tdt-0.6b-v3-onnx
    ("parakeet-encoder.int8.onnx", "6139d2fa7e1b086097b277c7149725edbab89cc7c7ae64b23c741be4055aff09"),
    ("parakeet-decoder.int8.onnx", "eea7483ee3d1a30375daedc8ed83e3960c91b098812127a0d99d1c8977667a70"),
    ("parakeet-vocab.txt", "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d"),
    ("parakeet-preprocessor.onnx", "a9fde1486ebfcc08f328d75ad4610c67835fea58c73ba57e3209a6f6cf019e9f"),
];

/// The expected SHA-256 for a given on-disk model file name, if one is pinned.
fn expected_sha256(filename: &str) -> Option<&'static str> {
    MODEL_SHA256
        .iter()
        .find(|(name, _)| *name == filename)
        .map(|(_, hash)| *hash)
}

fn file_present(path: &Path) -> bool {
    path.exists() && path.metadata().map(|m| m.len() > 0).unwrap_or(false)
}

#[spacron_rpc_macro::spacron_command]
pub async fn list_downloadable_models() -> Result<Vec<ModelInfo>, String> {
    let models_dir = get_models_dir();
    let mut list = vec![
        ModelInfo {
            id: "whisper-tiny-en".to_string(),
            name: "Whisper Tiny (English)".to_string(),
            category: "stt".to_string(),
            size: "74 MB".to_string(),
            description: "Super fast, lightweight English transcription. Runs well on any CPU.".to_string(),
            url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin".to_string(),
            filename: "ggml-tiny.en.bin".to_string(),
            downloaded: false,
            downloaded_size_bytes: None,
        },
        ModelInfo {
            id: "whisper-base-en".to_string(),
            name: "Whisper Base (English)".to_string(),
            category: "stt".to_string(),
            size: "141 MB".to_string(),
            description: "Balanced speed and accuracy English transcription.".to_string(),
            url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin".to_string(),
            filename: "ggml-base.en.bin".to_string(),
            downloaded: false,
            downloaded_size_bytes: None,
        },
        ModelInfo {
            id: "whisper-small-en".to_string(),
            name: "Whisper Small (English)".to_string(),
            category: "stt".to_string(),
            size: "465 MB".to_string(),
            description: "Higher-accuracy English transcription. A solid step up from Base on capable machines.".to_string(),
            url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin".to_string(),
            filename: "ggml-small.en.bin".to_string(),
            downloaded: false,
            downloaded_size_bytes: None,
        },
        ModelInfo {
            id: "whisper-large-v3-turbo-q5".to_string(),
            name: "Whisper Large v3 Turbo (Quantized)".to_string(),
            category: "stt".to_string(),
            size: "547 MB".to_string(),
            description: "Latest Whisper Turbo, quantized. Near large-v3 accuracy, multilingual, at a fraction of the size.".to_string(),
            url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin".to_string(),
            filename: "ggml-large-v3-turbo-q5_0.bin".to_string(),
            downloaded: false,
            downloaded_size_bytes: None,
        },
        ModelInfo {
            id: "whisper-large-v3-turbo".to_string(),
            name: "Whisper Large v3 Turbo (Full)".to_string(),
            category: "stt".to_string(),
            size: "1.5 GB".to_string(),
            description: "Highest-accuracy multilingual transcription. Best on machines with ample RAM and CPU.".to_string(),
            url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin".to_string(),
            filename: "ggml-large-v3-turbo.bin".to_string(),
            downloaded: false,
            downloaded_size_bytes: None,
        },
        ModelInfo {
            id: "parakeet-tdt-v3".to_string(),
            name: "NVIDIA Parakeet TDT v3 (Multilingual)".to_string(),
            category: "stt".to_string(),
            size: "640 MB".to_string(),
            description: "Latest NVIDIA Parakeet, with top-tier accuracy, very fast, ~25 languages. Runs locally via native ONNX. Needs ample RAM.".to_string(),
            url: PARAKEET_FILES[0].0.to_string(),
            filename: PARAKEET_FILES[0].1.to_string(),
            downloaded: false,
            downloaded_size_bytes: None,
        },
        ModelInfo {
            id: "silero-vad".to_string(),
            name: "Silero VAD (Smart voice detection)".to_string(),
            category: "stt".to_string(),
            size: "~2 MB".to_string(),
            description: "Neural voice-activity detector. Powers the optional Smart VAD mode: far better speech vs. noise separation than the built-in level gate, with fewer false turns from clicks, fans and background chatter. Tiny download.".to_string(),
            url: "https://github.com/snakers4/silero-vad/raw/master/src/silero_vad/data/silero_vad.onnx".to_string(),
            filename: crate::commands::vad::SILERO_VAD_FILENAME.to_string(),
            downloaded: false,
            downloaded_size_bytes: None,
        },
        ModelInfo {
            id: "kokoro-tts".to_string(),
            name: "Kokoro 82M (Local Read aloud)".to_string(),
            category: "tts".to_string(),
            size: "~120 MB".to_string(),
            description: "Fast, natural offline text-to-speech (28 English voices). Runs locally via ONNX Runtime.".to_string(),
            url: KOKORO_FILES[0].0.to_string(),
            filename: KOKORO_FILES[0].1.to_string(),
            downloaded: false,
            downloaded_size_bytes: None,
        },
    ];

    for model in &mut list {
        // Collect the on-disk files that make up this model so we can report the
        // real total size (some models ship as several files).
        let files: Vec<PathBuf> = if model.id == "parakeet-tdt-v3" {
            PARAKEET_FILES
                .iter()
                .map(|(_, filename, _)| models_dir.join(filename))
                .collect()
        } else if model.id == "kokoro-tts" {
            KOKORO_FILES
                .iter()
                .map(|(_, filename, _)| models_dir.join(filename))
                .collect()
        } else {
            vec![models_dir.join(&model.filename)]
        };

        model.downloaded = files.iter().all(|p| file_present(p));
        model.downloaded_size_bytes = if model.downloaded {
            Some(
                files
                    .iter()
                    .filter_map(|p| fs::metadata(p).ok().map(|m| m.len()))
                    .sum(),
            )
        } else {
            None
        };
    }

    Ok(list)
}

#[spacron_rpc_macro::spacron_command]
pub async fn download_model(app_handle: HostHandle, model_id: String) -> Result<(), String> {
    // 1. Guard against duplicate active downloads
    {
        let mut active = active_downloads().lock().map_err(|_| "Failed to lock active downloads")?;
        if active.contains(&model_id) {
            return Err("Model is already downloading".to_string());
        }
        active.insert(model_id.clone());
    }

    // 2. Resolve URLs and filenames
    let models_dir = get_models_dir();
    fs::create_dir_all(&models_dir).map_err(|e| format!("Failed to create models directory: {}", e))?;

    let (url, filename) = match model_id.as_str() {
        "whisper-tiny-en" => (
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin".to_string(),
            "ggml-tiny.en.bin".to_string()
        ),
        "whisper-base-en" => (
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin".to_string(),
            "ggml-base.en.bin".to_string()
        ),
        "whisper-small-en" => (
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin".to_string(),
            "ggml-small.en.bin".to_string()
        ),
        "whisper-large-v3-turbo-q5" => (
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin".to_string(),
            "ggml-large-v3-turbo-q5_0.bin".to_string()
        ),
        "whisper-large-v3-turbo" => (
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin".to_string(),
            "ggml-large-v3-turbo.bin".to_string()
        ),
        "parakeet-tdt-v3" => (PARAKEET_FILES[0].0.to_string(), PARAKEET_FILES[0].1.to_string()),
        "kokoro-tts" => (KOKORO_FILES[0].0.to_string(), KOKORO_FILES[0].1.to_string()),
        "silero-vad" => (
            "https://github.com/snakers4/silero-vad/raw/master/src/silero_vad/data/silero_vad.onnx".to_string(),
            crate::commands::vad::SILERO_VAD_FILENAME.to_string()
        ),
        _ => {
            active_downloads().lock().unwrap().remove(&model_id);
            return Err("Unknown model ID".to_string());
        }
    };

    // 2b. Create a cancel token so the frontend can abort mid-download
    let cancel_token = Arc::new(AtomicBool::new(false));
    {
        if let Ok(mut tokens) = active_cancel_tokens().lock() {
            // Clean up stale tokens for completed/failed downloads
            tokens.retain(|id, _| active_downloads().lock().map(|a| a.contains(id)).unwrap_or(false));
            tokens.insert(model_id.clone(), cancel_token.clone());
        }
    }

    let app_handle_clone = app_handle.clone();
    let model_id_clone = model_id.clone();

    // Snapshot which of this model's FINAL files already exist on disk. On
    // cancel we only remove files THIS session created — deleting a pre-existing
    // complete copy would wipe a working install when a re-download is aborted.
    let preexisting_finals: std::collections::HashSet<std::path::PathBuf> = {
        let mut paths = vec![models_dir.join(&filename)];
        if model_id == "parakeet-tdt-v3" {
            for (_, fname, _) in PARAKEET_FILES.iter() {
                paths.push(models_dir.join(fname));
            }
        } else if model_id == "kokoro-tts" {
            for (_, fname, _) in KOKORO_FILES.iter() {
                paths.push(models_dir.join(fname));
            }
        }
        paths.into_iter().filter(|p| p.exists()).collect()
    };

    // 3. Run download loop in a background thread
    tokio::spawn(async move {
        let result = async {
            // Check cancellation before starting
            if cancel_token.load(Ordering::Relaxed) {
                return Err("Download cancelled".to_string());
            }

            // Download the main file
            download_file_inner(&app_handle_clone, &model_id_clone, &cancel_token, &url, &models_dir.join(&filename), "main").await?;

            // Check cancellation before Parakeet's remaining files
            if cancel_token.load(Ordering::Relaxed) {
                return Err("Download cancelled".to_string());
            }

            // Remaining files for multi-file ONNX models (the main file was downloaded above).
            let partner_files = match model_id_clone.as_str() {
                "parakeet-tdt-v3" => Some(PARAKEET_FILES),
                "kokoro-tts" => Some(KOKORO_FILES),
                _ => None,
            };
            if let Some(files) = partner_files {
                for (url, filename, phase) in files.iter().skip(1) {
                    download_file_inner(&app_handle_clone, &model_id_clone, &cancel_token, url, &models_dir.join(filename), phase).await?;
                }

                // The weights are useless without the ONNX Runtime that executes
                // them, and nothing in the build ships one — see
                // `commands/onnx_runtime.rs`. Fetching it here is what makes
                // "download Parakeet/Kokoro" mean it works out of the box: the
                // alternative is a completed download that still cannot run,
                // failing later with a message about a library the user never asked for.
                //
                // Deliberately not fatal. It is tens of megabytes against the
                // downloaded weights already on disk, and a platform with no prebuilt
                // runtime (Intel macOS) would otherwise be unable to finish a
                // download whose model files are all perfectly valid.
                if !crate::commands::onnx_runtime::runtime_present_in(&models_dir) {
                    let _ = app_handle_clone.emit("download-progress", DownloadProgressPayload {
                        model_id: model_id_clone.clone(),
                        progress: 99.0,
                        bytes_downloaded: 0,
                        total_bytes: None,
                        phase: "runtime".to_string(),
                    });
                    if let Err(e) = crate::commands::onnx_runtime::onnx_runtime_download().await {
                        eprintln!("[onnx] Could not install the ONNX Runtime library: {e}");
                    }
                }
            }

            Ok::<(), String>(())
        }.await;

        // Clean up active download list
        if let Ok(mut active) = active_downloads().lock() {
            active.remove(&model_id_clone);
        }
        // Clean up cancel token
        if let Ok(mut tokens) = active_cancel_tokens().lock() {
            tokens.remove(&model_id_clone);
        }

        // Remove partial files on cancellation
        let was_cancelled = result.as_ref().is_err_and(|e| e == "Download cancelled");
        let model_id_for_cleanup = model_id_clone.clone();

        // Notify final status
        match &result {
            Ok(_) => {
                let _ = app_handle_clone.emit("download-progress", DownloadProgressPayload {
                    model_id: model_id_clone,
                    progress: 100.0,
                    bytes_downloaded: 0,
                    total_bytes: None,
                    phase: "done".to_string(),
                });
            }
            Err(err) => {
                if was_cancelled {
                    let _ = app_handle_clone.emit("download-cancelled", DownloadErrorPayload {
                        model_id: model_id_clone.clone(),
                        error: "Download cancelled by user".to_string(),
                    });
                } else {
                    let _ = app_handle_clone.emit("download-error", DownloadErrorPayload {
                        model_id: model_id_clone,
                        error: err.clone(),
                    });
                }
            }
        }

        // Clean up any partial download files after cancellation
        if was_cancelled {
            // Always drop the in-flight `.downloading` temp. Only drop a FINAL
            // file if this session created it (not in `preexisting_finals`), so a
            // cancelled re-download can never delete a previously installed,
            // complete copy. Partner files this session freshly renamed to their
            // final name are still cleaned up (they weren't pre-existing),
            // avoiding complete-but-orphaned leftovers of a partial download.
            let main_final = models_dir.join(&filename);
            let _ = fs::remove_file(main_final.with_extension("downloading"));
            if !preexisting_finals.contains(&main_final) {
                let _ = fs::remove_file(&main_final);
            }
            let cleanup_files = match model_id_for_cleanup.as_str() {
                "parakeet-tdt-v3" => Some(PARAKEET_FILES),
                "kokoro-tts" => Some(KOKORO_FILES),
                _ => None,
            };
            if let Some(files) = cleanup_files {
                for (_, filename, _) in files.iter() {
                    let p = models_dir.join(filename);
                    let _ = fs::remove_file(p.with_extension("downloading"));
                    if !preexisting_finals.contains(&p) {
                        let _ = fs::remove_file(&p);
                    }
                }
            }
        }
    });

    Ok(())
}

/// How long the server may go without sending anything before the connection is
/// treated as dropped.
const STALL_LIMIT: Duration = Duration::from_secs(30);
/// Dropped connections in a row, with no new bytes, before giving up.
const MAX_FAILED_ATTEMPTS: u32 = 6;

/// Why one connection ended before the file was complete.
enum FetchError {
    /// Worth reconnecting: a drop, a stall, or a busy server.
    Dropped(String),
    /// Reconnecting cannot help.
    Fatal(String),
}

/// A partly downloaded file, carried across reconnects.
struct PartialFile {
    file: fs::File,
    hasher: sha2::Sha256,
    downloaded: u64,
    total: Option<u64>,
    etag: Option<reqwest::header::HeaderValue>,
}

impl PartialFile {
    fn create(path: &Path) -> Result<Self, String> {
        Ok(Self {
            file: fs::File::create(path)
                .map_err(|e| format!("Failed to create temporary file: {}", e))?,
            hasher: sha2::Digest::new(),
            downloaded: 0,
            total: None,
            etag: None,
        })
    }

    fn restart(&mut self) -> Result<(), String> {
        self.file
            .set_len(0)
            .and_then(|_| std::io::Seek::rewind(&mut self.file))
            .map_err(|e| format!("Failed to restart temporary file: {}", e))?;
        self.hasher = sha2::Digest::new();
        self.downloaded = 0;
        self.total = None;
        self.etag = None;
        Ok(())
    }
}

/// Makes one connection and appends what it delivers, continuing from
/// `part.downloaded`.
async fn fetch_once(
    client: &reqwest::Client,
    url: &str,
    part: &mut PartialFile,
    cancel_token: &AtomicBool,
    on_progress: &mut (dyn FnMut(u64, Option<u64>) + Send),
) -> Result<(), FetchError> {
    use reqwest::{header, StatusCode};

    // Unencoded, so byte offsets and the total mean the file's own bytes.
    let mut request = client.get(url).header(header::ACCEPT_ENCODING, "identity");
    if part.downloaded > 0 {
        request = request.header(header::RANGE, format!("bytes={}-", part.downloaded));
    }
    let response = tokio::time::timeout(STALL_LIMIT, request.send())
        .await
        .map_err(|_| FetchError::Dropped("The download server did not answer".to_string()))?
        .map_err(|e| FetchError::Dropped(format!("Failed to connect to download server: {}", e)))?;

    let status = response.status();
    if status == StatusCode::RANGE_NOT_SATISFIABLE {
        part.restart().map_err(FetchError::Fatal)?;
        return Err(FetchError::Dropped("The server could not resume the download".to_string()));
    }
    if !status.is_success() {
        let message = format!("Server returned error code: {}", status);
        let busy = status.is_server_error()
            || status == StatusCode::TOO_MANY_REQUESTS
            || status == StatusCode::REQUEST_TIMEOUT;
        return Err(if busy { FetchError::Dropped(message) } else { FetchError::Fatal(message) });
    }

    let etag = response.headers().get(header::ETAG).cloned();
    if part.downloaded > 0 {
        let resumes_here = status == StatusCode::PARTIAL_CONTENT
            && response
                .headers()
                .get(header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v.starts_with(&format!("bytes {}-", part.downloaded)));
        if !resumes_here || etag != part.etag {
            part.restart().map_err(FetchError::Fatal)?;
            // A plain 200 is the whole file again, so it can be used as it is.
            if status == StatusCode::PARTIAL_CONTENT {
                return Err(FetchError::Dropped("The file changed during the download".to_string()));
            }
        }
    }
    if part.downloaded == 0 {
        part.total = response.content_length();
        part.etag = etag;
    }

    let mut stream = response.bytes_stream();
    let mut last_data = std::time::Instant::now();
    loop {
        if cancel_token.load(Ordering::Relaxed) {
            return Err(FetchError::Fatal("Download cancelled".to_string()));
        }
        // Short waits, so Cancel also works while the connection is silent.
        let chunk = match tokio::time::timeout(Duration::from_millis(500), stream.next()).await {
            Err(_) if last_data.elapsed() >= STALL_LIMIT => {
                return Err(FetchError::Dropped("The download stopped receiving data".to_string()));
            }
            Err(_) => continue,
            Ok(None) => break,
            Ok(Some(chunk)) => chunk
                .map_err(|e| FetchError::Dropped(format!("Error while downloading stream: {}", e)))?,
        };
        last_data = std::time::Instant::now();
        std::io::Write::write_all(&mut part.file, &chunk)
            .map_err(|e| FetchError::Fatal(format!("Failed to write chunk to disk: {}", e)))?;
        sha2::Digest::update(&mut part.hasher, &chunk);
        part.downloaded += chunk.len() as u64;
        on_progress(part.downloaded, part.total);
    }

    match part.total {
        Some(total) if part.downloaded < total => {
            Err(FetchError::Dropped("The connection closed early".to_string()))
        }
        _ => Ok(()),
    }
}

/// Downloads `url` to `temp_path`, reconnecting and resuming after a drop, and
/// returns the file's SHA-256 as hex.
async fn fetch_resuming(
    url: &str,
    temp_path: &Path,
    cancel_token: &AtomicBool,
    retry_delay: Duration,
    on_progress: &mut (dyn FnMut(u64, Option<u64>) + Send),
) -> Result<String, String> {
    let client = reqwest::Client::new();
    let mut part = PartialFile::create(temp_path)?;
    let mut furthest = 0;
    let mut failures = 0;

    loop {
        match fetch_once(&client, url, &mut part, cancel_token, on_progress).await {
            Ok(()) => break,
            Err(FetchError::Fatal(e)) => return Err(e),
            Err(FetchError::Dropped(e)) => {
                // Only new ground counts, so a server that cannot resume and
                // keeps dropping still ends in an error.
                if part.downloaded > furthest {
                    furthest = part.downloaded;
                    failures = 0;
                }
                failures += 1;
                if failures >= MAX_FAILED_ATTEMPTS {
                    return Err(format!("{e}. Check your internet connection and try again."));
                }
                eprintln!("[models] {e}; reconnecting at byte {}", part.downloaded);
                let resume_at = std::time::Instant::now() + retry_delay * failures;
                while std::time::Instant::now() < resume_at {
                    if cancel_token.load(Ordering::Relaxed) {
                        return Err("Download cancelled".to_string());
                    }
                    tokio::time::sleep(retry_delay.min(Duration::from_millis(250))).await;
                }
            }
        }
    }

    std::io::Write::flush(&mut part.file).map_err(|e| format!("Failed to flush file: {}", e))?;
    let digest = sha2::Digest::finalize(part.hasher);
    Ok(digest.iter().map(|b| format!("{:02x}", b)).collect())
}

async fn download_file_inner(
    app_handle: &HostHandle,
    model_id: &str,
    cancel_token: &AtomicBool,
    url: &str,
    dest_path: &Path,
    phase: &str,
) -> Result<(), String> {
    // Download to a temporary file, then rename to prevent partial/corrupt files
    let temp_path = dest_path.with_extension("downloading");
    let mut last_progress_emit = std::time::Instant::now();
    let mut on_progress = |downloaded: u64, total: Option<u64>| {
        // Throttle progress updates to avoid flooding the IPC channel
        if last_progress_emit.elapsed().as_millis() <= 100 {
            return;
        }
        let _ = app_handle.emit("download-progress", DownloadProgressPayload {
            model_id: model_id.to_string(),
            progress: total.map_or(0.0, |t| (downloaded as f64 / t as f64) * 100.0),
            bytes_downloaded: downloaded,
            total_bytes: total,
            phase: phase.to_string(),
        });
        last_progress_emit = std::time::Instant::now();
    };
    let actual_hex =
        fetch_resuming(url, &temp_path, cancel_token, Duration::from_secs(2), &mut on_progress).await?;

    // Integrity gate: reject a file whose SHA-256 doesn't match the pinned value
    // and discard it, so a tampered download never reaches its final path (and is
    // never loaded by the ONNX / whisper runtimes). A file with no pinned digest
    // is accepted as-is.
    let name = dest_path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    if expected_sha256(name).is_some_and(|expected| !actual_hex.eq_ignore_ascii_case(expected)) {
        let _ = fs::remove_file(&temp_path);
        return Err(format!(
            "{name} did not match the version Spacron expects, so it was discarded. If this happens again, update Spacron."
        ));
    }

    if dest_path.exists() {
        fs::remove_file(dest_path).map_err(|e| format!("Failed to replace old file: {}", e))?;
    }
    fs::rename(&temp_path, dest_path)
        .map_err(|e| format!("Failed to finalize model download: {}", e))?;

    Ok(())
}

#[spacron_rpc_macro::spacron_command]
pub async fn cancel_download(model_id: String) -> Result<(), String> {
    // Signal cancellation by setting the cancel token
    if let Ok(tokens) = active_cancel_tokens().lock() {
        if let Some(token) = tokens.get(&model_id) {
            token.store(true, Ordering::Relaxed);
            return Ok(());
        }
    }
    Err("No active download found for this model".to_string())
}

#[spacron_rpc_macro::spacron_command]
pub async fn delete_model(model_id: String) -> Result<(), String> {
    // Drop any cached whisper context so a re-download reloads fresh weights.
    #[cfg(feature = "whisper-stt")]
    if model_id.starts_with("whisper") {
        crate::commands::whisper::reset_whisper();
    }
    let models_dir = get_models_dir();
    let filename = match model_id.as_str() {
        "whisper-tiny-en" => "ggml-tiny.en.bin",
        "whisper-base-en" => "ggml-base.en.bin",
        "whisper-small-en" => "ggml-small.en.bin",
        "whisper-large-v3-turbo-q5" => "ggml-large-v3-turbo-q5_0.bin",
        "whisper-large-v3-turbo" => "ggml-large-v3-turbo.bin",
        "parakeet-tdt-v3" => {
            // Drop cached ONNX sessions so re-download reloads fresh files.
            crate::commands::parakeet::reset_parakeet();
            for (_, filename, _) in PARAKEET_FILES.iter() {
                let p = models_dir.join(filename);
                if p.exists() {
                    let _ = fs::remove_file(p);
                }
            }
            return Ok(());
        }
        "kokoro-tts" => {
            crate::commands::kokoro::reset_kokoro();
            for (_, filename, _) in KOKORO_FILES.iter() {
                let p = models_dir.join(filename);
                if p.exists() {
                    let _ = fs::remove_file(p);
                }
            }
            return Ok(());
        }
        "silero-vad" => {
            // Drop live VAD sessions — the model file they were built from is going away.
            crate::commands::vad::reset_vad();
            let p = models_dir.join(crate::commands::vad::SILERO_VAD_FILENAME);
            if p.exists() {
                fs::remove_file(p).map_err(|e| format!("Failed to remove model file: {}", e))?;
            }
            return Ok(());
        }
        _ => return Err("Unknown model ID".to_string()),
    };

    let path = models_dir.join(filename);
    if path.exists() {
        fs::remove_file(path).map_err(|e| format!("Failed to remove model file: {}", e))?;
    }
    Ok(())
}

#[spacron_rpc_macro::spacron_command]
pub async fn get_model_path(model_id: String) -> Result<String, String> {
    let models_dir = get_models_dir();
    let filename = match model_id.as_str() {
        "whisper-tiny-en" => "ggml-tiny.en.bin",
        "whisper-base-en" => "ggml-base.en.bin",
        "whisper-small-en" => "ggml-small.en.bin",
        "whisper-large-v3-turbo-q5" => "ggml-large-v3-turbo-q5_0.bin",
        "whisper-large-v3-turbo" => "ggml-large-v3-turbo.bin",
        "parakeet-tdt-v3" => PARAKEET_FILES[0].1,
        "kokoro-tts" => KOKORO_FILES[0].1,
        _ => return Err("Unknown model ID".to_string()),
    };

    let path = models_dir.join(filename);
    if !path.exists() {
        return Err("Model is not downloaded".to_string());
    }

    Ok(path.to_string_lossy().to_string())
}


#[allow(dead_code)]
fn wav_to_f32_pcm(wav_bytes: &[u8]) -> Result<Vec<f32>, String> {
    if wav_bytes.len() < 44 {
        return Err("WAV file is too short".to_string());
    }
    
    if &wav_bytes[0..4] != b"RIFF" || &wav_bytes[8..12] != b"WAVE" {
        return Err("Not a valid WAV file".to_string());
    }

    // Skip the 44-byte WAV header and parse s16le PCM samples
    let pcm_data = &wav_bytes[44..];
    let num_samples = pcm_data.len() / 2;
    let mut f32_samples = Vec::with_capacity(num_samples);

    for i in 0..num_samples {
        let sample_bytes = [pcm_data[i * 2], pcm_data[i * 2 + 1]];
        let sample_i16 = i16::from_le_bytes(sample_bytes);
        f32_samples.push(sample_i16 as f32 / 32768.0);
    }

    Ok(f32_samples)
}

/// Warm up the local speech model as a dictation starts. A model that is not
/// installed is not an error here: transcribing reports that properly.
#[spacron_rpc_macro::spacron_command]
pub async fn local_stt_preload(model_id: String) -> Result<(), String> {
    if model_id.starts_with("whisper") {
        #[cfg(feature = "whisper-stt")]
        if let Ok(path) = get_model_path(model_id).await {
            return tokio::task::spawn_blocking(move || {
                crate::commands::whisper::preload(PathBuf::from(path))
            })
            .await
            .map_err(|e| format!("Preload task failed: {e}"))?;
        }
        return Ok(());
    }
    if !model_id.starts_with("parakeet") {
        return Ok(());
    }
    let models_dir = get_models_dir();
    let [encoder, decoder, vocab, preprocessor] =
        [0, 1, 2, 3].map(|index: usize| models_dir.join(PARAKEET_FILES[index].1));
    if [&encoder, &decoder, &vocab, &preprocessor].iter().any(|path| !path.exists()) {
        return Ok(());
    }
    tokio::task::spawn_blocking(move || {
        crate::commands::parakeet::preload(encoder, decoder, preprocessor, vocab)
    })
    .await
    .map_err(|e| format!("Preload task failed: {e}"))?
}

#[spacron_rpc_macro::spacron_command]
pub async fn local_stt_transcribe(
    audio_bytes: Option<Vec<u8>>,
    audio_base64: Option<String>,
    model_id: String,
    // Hotword biasing: the developer's custom vocabulary as one line. Whisper
    // conditions its decoding on it, so project names/API terms come out
    // spelled right. Parakeet has no conditioning input and ignores it.
    initial_prompt: Option<String>,
) -> Result<String, String> {
    #[cfg(not(feature = "whisper-stt"))]
    let _ = initial_prompt;

    let audio_bytes = if let Some(b64) = audio_base64 {
        let trimmed = b64.trim();
        if !trimmed.is_empty() {
            use base64::Engine as _;
            base64::engine::general_purpose::STANDARD
                .decode(trimmed)
                .map_err(|err| format!("Invalid base64 audio payload: {err}"))?
        } else {
            audio_bytes.unwrap_or_default()
        }
    } else {
        audio_bytes.unwrap_or_default()
    };

    if model_id.starts_with("parakeet") {
        let models_dir = get_models_dir();
        let encoder = models_dir.join(PARAKEET_FILES[0].1);
        let decoder = models_dir.join(PARAKEET_FILES[1].1);
        let vocab = models_dir.join(PARAKEET_FILES[2].1);
        let preprocessor = models_dir.join(PARAKEET_FILES[3].1);
        for p in [&encoder, &decoder, &vocab, &preprocessor] {
            if !p.exists() {
                return Err(format!(
                    "Parakeet model file missing: {}. Re-download the model in Settings.",
                    p.file_name().and_then(|n| n.to_str()).unwrap_or("?")
                ));
            }
        }
        // ONNX inference is blocking CPU work; keep it off the async runtime threads.
        return tokio::task::spawn_blocking(move || {
            crate::commands::parakeet::transcribe_wav(
                &audio_bytes,
                encoder,
                decoder,
                preprocessor,
                vocab,
            )
        })
        .await
        .map_err(|e| format!("Transcription task failed: {e}"))?;
    }

    if model_id.starts_with("whisper") {
        #[cfg(feature = "whisper-stt")]
        {
            let model_path = PathBuf::from(get_model_path(model_id).await?);
            return tokio::task::spawn_blocking(move || {
                crate::commands::whisper::transcribe_wav(&audio_bytes, model_path, initial_prompt.as_deref())
            })
            .await
            .map_err(|e| format!("Transcription task failed: {e}"))?;
        }
        #[cfg(not(feature = "whisper-stt"))]
        {
            return Err(
                "This build was compiled without Whisper support. Select NVIDIA Parakeet TDT v3, or rebuild with the `whisper-stt` feature.".to_string(),
            );
        }
    }

    Err(format!("Unsupported local STT model: {model_id}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every downloadable model file must carry a pinned SHA-256 so a future
    /// model addition can't silently ship without integrity verification.
    #[test]
    fn every_model_file_has_a_pinned_digest() {
        // Whisper single-file models (names must match list_downloadable_models
        // and get_model_path).
        for name in [
            "ggml-tiny.en.bin",
            "ggml-base.en.bin",
            "ggml-small.en.bin",
            "ggml-large-v3-turbo-q5_0.bin",
            "ggml-large-v3-turbo.bin",
        ] {
            assert!(
                expected_sha256(name).is_some(),
                "missing pinned digest for {name}"
            );
        }
        // Parakeet multi-file set.
        for (_, filename, _) in PARAKEET_FILES.iter() {
            assert!(
                expected_sha256(filename).is_some(),
                "missing pinned digest for {filename}"
            );
        }
    }

    /// Guard against typos: each pinned digest is a 64-char lowercase hex string.
    #[test]
    fn pinned_digests_are_well_formed() {
        for (name, hash) in MODEL_SHA256.iter() {
            assert_eq!(hash.len(), 64, "{name} digest is not 64 hex chars");
            assert!(
                hash.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()),
                "{name} digest is not lowercase hex"
            );
        }
    }

    /// A moving branch can stop matching the pinned digests at any time.
    #[test]
    fn parakeet_urls_name_a_fixed_commit() {
        for (url, _, _) in PARAKEET_FILES.iter() {
            let rev = url.split("/resolve/").nth(1).and_then(|r| r.split('/').next()).unwrap();
            assert!(rev.len() == 40 && rev.bytes().all(|b| b.is_ascii_hexdigit()), "{url}");
        }
    }

    /// Serves `body`, sending at most `per_connection` bytes before hanging up.
    /// Returns the URL and the `Range` start of each request.
    async fn flaky_server(
        body: Vec<u8>,
        per_connection: usize,
        ranges: bool,
    ) -> (String, Arc<Mutex<Vec<usize>>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/model", listener.local_addr().unwrap());
        let starts = Arc::new(Mutex::new(Vec::new()));
        let seen = starts.clone();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    request.push(socket.read_u8().await.unwrap());
                }
                let request = String::from_utf8(request).unwrap().to_lowercase();
                let start = request
                    .split("range: bytes=")
                    .nth(1)
                    .and_then(|r| r.split('-').next())
                    .map_or(0, |n| n.parse::<usize>().unwrap());
                seen.lock().unwrap().push(start);
                let (from, status) = if ranges && start > 0 {
                    let range = format!("bytes {start}-{}/{}", body.len() - 1, body.len());
                    (start, format!("206 Partial Content\r\nContent-Range: {range}"))
                } else {
                    (0, "200 OK".to_string())
                };
                let left = &body[from..];
                let head = format!(
                    "HTTP/1.1 {status}\r\nETag: \"a\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    left.len()
                );
                let _ = socket.write_all(head.as_bytes()).await;
                let _ = socket.write_all(&left[..left.len().min(per_connection)]).await;
                let _ = socket.shutdown().await;
            }
        });
        (url, starts)
    }

    fn sha256_hex(bytes: &[u8]) -> String {
        <sha2::Sha256 as sha2::Digest>::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
    }

    #[tokio::test]
    async fn a_dropped_download_resumes_where_it_stopped() {
        let body: Vec<u8> = (0..100_000u32).map(|n| (n % 251) as u8).collect();
        // More drops than MAX_FAILED_ATTEMPTS: progress must keep it going.
        let (url, starts) = flaky_server(body.clone(), 10_000, true).await;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("m.downloading");
        let hash = fetch_resuming(&url, &path, &AtomicBool::new(false), Duration::from_millis(1), &mut |_, _| {})
            .await
            .unwrap();
        assert_eq!(hash, sha256_hex(&body));
        assert_eq!(fs::read(&path).unwrap(), body);
        let starts = starts.lock().unwrap();
        assert!(starts.len() > MAX_FAILED_ATTEMPTS as usize);
        assert!(starts.windows(2).all(|w| w[0] < w[1]), "{starts:?}");
    }

    #[tokio::test]
    async fn a_server_that_cannot_resume_ends_in_an_error() {
        let (url, starts) = flaky_server(vec![7; 50_000], 10_000, false).await;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("m.downloading");
        let result =
            fetch_resuming(&url, &path, &AtomicBool::new(false), Duration::from_millis(1), &mut |_, _| {}).await;
        assert!(result.is_err());
        assert!(starts.lock().unwrap().len() <= 2 * MAX_FAILED_ATTEMPTS as usize);
    }

    /// Fetches the real Parakeet files into `SPACRON_MODEL_TEST_DIR`.
    #[tokio::test]
    #[ignore = "downloads 670 MB"]
    async fn the_real_parakeet_files_match_their_digests() {
        let dir = PathBuf::from(std::env::var("SPACRON_MODEL_TEST_DIR").unwrap());
        for (url, name, _) in PARAKEET_FILES.iter().rev() {
            let hash = fetch_resuming(url, &dir.join(name), &AtomicBool::new(false), Duration::from_secs(2), &mut |_, _| {})
                .await
                .unwrap();
            assert_eq!(Some(hash.as_str()), expected_sha256(name), "{name}");
        }
    }

    #[test]
    fn unknown_file_is_not_pinned() {
        assert!(expected_sha256("totally-unknown.bin").is_none());
    }
}

