//! Versioned external asset pack index and bounded on-demand reader.
//!
//! Games address external assets strictly by logical ID, never by host paths
//! or URLs. Pure Rust hosts, desktop/mobile native shells, and Web shells share
//! the same `asset-manifest.json` v1 contract.
#![forbid(unsafe_code)]

use std::{
    collections::BTreeMap,
    fmt, fs,
    path::{Component, Path, PathBuf},
    sync::Mutex,
};

pub const ASSET_MANIFEST_VERSION: u32 = 1;
/// Hard cap for a single external asset read (64 MiB).
pub const MAX_ASSET_BYTES: usize = 64 << 20;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssetEntry {
    pub id: String,
    pub path: String,
    pub version: String,
    pub bytes: u64,
    pub kind: String,
    pub deps: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssetManifest {
    pub version: u32,
    pub entries: BTreeMap<String, AssetEntry>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AssetRecord {
    pub requests: u64,
    pub bytes_read: u64,
    pub failures: u64,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AssetPackError {
    InvalidManifest(String),
    UnknownId(String),
    Missing { id: String, detail: String },
    Corrupt { id: String, detail: String },
    Io { id: String, detail: String },
}

impl fmt::Display for AssetPackError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidManifest(msg) => write!(f, "TIDE_ASSET_MANIFEST {msg}"),
            Self::UnknownId(id) => write!(f, "TIDE_ASSET_UNKNOWN {id}"),
            Self::Missing { id, detail } => write!(f, "TIDE_ASSET_MISSING {id}: {detail}"),
            Self::Corrupt { id, detail } => write!(f, "TIDE_ASSET_CORRUPT {id}: {detail}"),
            Self::Io { id, detail } => write!(f, "TIDE_ASSET_IO {id}: {detail}"),
        }
    }
}

impl std::error::Error for AssetPackError {}

/// Platform-agnostic source of raw external asset bytes addressed by safe
/// manifest-relative POSIX paths (e.g. `assets/west-warehouse.glb`).
pub trait AssetSource: Send + Sync {
    fn read_path(&self, rel_path: &str) -> Result<Vec<u8>, SourceError>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SourceError {
    NotFound(String),
    Io(String),
}

/// Filesystem directory source used by desktop, iOS bundle, and pure Rust hosts.
pub struct DirAssetSource {
    root: PathBuf,
}

impl DirAssetSource {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }
}

impl AssetSource for DirAssetSource {
    fn read_path(&self, rel_path: &str) -> Result<Vec<u8>, SourceError> {
        validate_rel_path(rel_path).map_err(SourceError::Io)?;
        let full = self.root.join(rel_path);
        match fs::symlink_metadata(&full) {
            Ok(meta) if meta.file_type().is_file() => {
                if meta.len() as usize > MAX_ASSET_BYTES {
                    return Err(SourceError::Io(format!(
                        "asset exceeds {} bytes limit",
                        MAX_ASSET_BYTES
                    )));
                }
                fs::read(&full).map_err(|e| {
                    if e.kind() == std::io::ErrorKind::NotFound {
                        SourceError::NotFound(rel_path.to_owned())
                    } else {
                        SourceError::Io(e.to_string())
                    }
                })
            }
            Ok(_) => Err(SourceError::Io(format!("not a regular file: {rel_path}"))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                Err(SourceError::NotFound(rel_path.to_owned()))
            }
            Err(e) => Err(SourceError::Io(e.to_string())),
        }
    }
}

/// Closure-backed source for Android `AssetManager` or custom embedded bundles.
pub struct FnAssetSource<F> {
    reader: F,
}

impl<F> FnAssetSource<F>
where
    F: Fn(&str) -> Result<Vec<u8>, SourceError> + Send + Sync,
{
    pub fn new(reader: F) -> Self {
        Self { reader }
    }
}

impl<F> AssetSource for FnAssetSource<F>
where
    F: Fn(&str) -> Result<Vec<u8>, SourceError> + Send + Sync,
{
    fn read_path(&self, rel_path: &str) -> Result<Vec<u8>, SourceError> {
        validate_rel_path(rel_path).map_err(SourceError::Io)?;
        (self.reader)(rel_path)
    }
}

/// Thread-safe external asset pack reader with per-ID request/byte/error accounting.
pub struct AssetPackReader {
    manifest: AssetManifest,
    source: Box<dyn AssetSource>,
    stats: Mutex<BTreeMap<String, AssetRecord>>,
}

impl AssetPackReader {
    pub fn new(manifest: AssetManifest, source: Box<dyn AssetSource>) -> Self {
        Self {
            manifest,
            source,
            stats: Mutex::new(BTreeMap::new()),
        }
    }

    /// Open an asset pack rooted at `dir` by reading `dir/asset-manifest.json`.
    pub fn open_dir(dir: impl Into<PathBuf>) -> Result<Self, AssetPackError> {
        let root = dir.into();
        let manifest_path = root.join("asset-manifest.json");
        let text = fs::read_to_string(&manifest_path)
            .map_err(|e| AssetPackError::InvalidManifest(format!("read manifest: {e}")))?;
        let manifest = AssetManifest::parse_json(&text)?;
        Ok(Self::new(manifest, Box::new(DirAssetSource::new(root))))
    }

    pub fn manifest(&self) -> &AssetManifest {
        &self.manifest
    }

    pub fn entry(&self, id: &str) -> Option<&AssetEntry> {
        self.manifest.entries.get(id)
    }

    /// Read raw bytes for logical `id`, validating declared size and SHA-256 version.
    pub fn read(&self, id: &str) -> Result<Vec<u8>, AssetPackError> {
        let Some(entry) = self.manifest.entries.get(id) else {
            self.record_failure(id, format!("TIDE_ASSET_UNKNOWN {id}"));
            return Err(AssetPackError::UnknownId(id.to_owned()));
        };
        let result = match self.source.read_path(&entry.path) {
            Ok(bytes) => {
                if bytes.len() > MAX_ASSET_BYTES {
                    Err(AssetPackError::Corrupt {
                        id: id.to_owned(),
                        detail: format!("size {} exceeds limit {}", bytes.len(), MAX_ASSET_BYTES),
                    })
                } else if bytes.len() as u64 != entry.bytes {
                    Err(AssetPackError::Corrupt {
                        id: id.to_owned(),
                        detail: format!(
                            "size mismatch: expected {} bytes, got {}",
                            entry.bytes,
                            bytes.len()
                        ),
                    })
                } else {
                    let actual_version = sha256_hex(&bytes);
                    if !entry.version.is_empty() && actual_version != entry.version {
                        Err(AssetPackError::Corrupt {
                            id: id.to_owned(),
                            detail: format!(
                                "version mismatch: expected {}, got {}",
                                entry.version, actual_version
                            ),
                        })
                    } else {
                        Ok(bytes)
                    }
                }
            }
            Err(SourceError::NotFound(detail)) => Err(AssetPackError::Missing {
                id: id.to_owned(),
                detail,
            }),
            Err(SourceError::Io(detail)) => Err(AssetPackError::Io {
                id: id.to_owned(),
                detail,
            }),
        };
        let mut map = self.stats.lock().unwrap_or_else(|e| e.into_inner());
        let rec = map.entry(id.to_owned()).or_default();
        rec.requests += 1;
        match &result {
            Ok(bytes) => {
                rec.bytes_read += bytes.len() as u64;
                rec.last_error = None;
            }
            Err(err) => {
                rec.failures += 1;
                rec.last_error = Some(err.to_string());
            }
        }
        result
    }

    fn record_failure(&self, id: &str, message: String) {
        let mut map = self.stats.lock().unwrap_or_else(|e| e.into_inner());
        let rec = map.entry(id.to_owned()).or_default();
        rec.requests += 1;
        rec.failures += 1;
        rec.last_error = Some(message);
    }

    pub fn stats_snapshot(&self) -> BTreeMap<String, AssetRecord> {
        self.stats.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn manifest_json(&self) -> String {
        self.manifest.to_json()
    }

    pub fn stats_json(&self) -> String {
        let map = self.stats_snapshot();
        let mut out = String::from("{");
        for (i, (id, rec)) in map.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            push_json_string(&mut out, id);
            out.push_str(":{\"requests\":");
            out.push_str(&rec.requests.to_string());
            out.push_str(",\"bytesRead\":");
            out.push_str(&rec.bytes_read.to_string());
            out.push_str(",\"failures\":");
            out.push_str(&rec.failures.to_string());
            out.push_str(",\"lastError\":");
            match &rec.last_error {
                Some(err) => push_json_string(&mut out, err),
                None => out.push_str("null"),
            }
            out.push('}');
        }
        out.push('}');
        out
    }
}

impl AssetManifest {
    pub fn parse_json(input: &str) -> Result<Self, AssetPackError> {
        let value = JsonParser::new(input)
            .parse_all()
            .map_err(AssetPackError::InvalidManifest)?;
        let obj = value
            .as_object()
            .ok_or_else(|| AssetPackError::InvalidManifest("expected JSON object".into()))?;
        let version = obj
            .get("version")
            .and_then(JsonValue::as_u64)
            .ok_or_else(|| AssetPackError::InvalidManifest("missing integer version".into()))?;
        if version != u64::from(ASSET_MANIFEST_VERSION) {
            return Err(AssetPackError::InvalidManifest(format!(
                "unsupported manifest version {version}"
            )));
        }
        let raw_entries = obj
            .get("entries")
            .and_then(JsonValue::as_array)
            .ok_or_else(|| AssetPackError::InvalidManifest("missing entries array".into()))?;
        let mut entries = BTreeMap::new();
        for (idx, item) in raw_entries.iter().enumerate() {
            let row = item.as_object().ok_or_else(|| {
                AssetPackError::InvalidManifest(format!("entries[{idx}] must be an object"))
            })?;
            let id = req_str(row, "id", idx)?;
            validate_id(&id)?;
            if entries.contains_key(&id) {
                return Err(AssetPackError::InvalidManifest(format!(
                    "duplicate asset id '{id}'"
                )));
            }
            let path = req_str(row, "path", idx)?;
            validate_rel_path(&path).map_err(AssetPackError::InvalidManifest)?;
            let version = req_str(row, "version", idx)?;
            if !version.is_empty()
                && (version.len() != 64 || !version.bytes().all(|b| b.is_ascii_hexdigit()))
            {
                return Err(AssetPackError::InvalidManifest(format!(
                    "entries[{idx}].version must be 64-char hex sha256"
                )));
            }
            let bytes = row
                .get("bytes")
                .and_then(JsonValue::as_u64)
                .ok_or_else(|| {
                    AssetPackError::InvalidManifest(format!(
                        "entries[{idx}].bytes must be a non-negative integer"
                    ))
                })?;
            if bytes as usize > MAX_ASSET_BYTES {
                return Err(AssetPackError::InvalidManifest(format!(
                    "entries[{idx}].bytes exceeds maximum {MAX_ASSET_BYTES}"
                )));
            }
            let kind = row
                .get("kind")
                .and_then(JsonValue::as_str)
                .unwrap_or("binary")
                .to_owned();
            let mut deps = Vec::new();
            if let Some(raw_deps) = row.get("deps") {
                let arr = raw_deps.as_array().ok_or_else(|| {
                    AssetPackError::InvalidManifest(format!("entries[{idx}].deps must be array"))
                })?;
                for dep in arr {
                    let dep_id = dep.as_str().ok_or_else(|| {
                        AssetPackError::InvalidManifest(format!(
                            "entries[{idx}].deps items must be strings"
                        ))
                    })?;
                    validate_id(dep_id)?;
                    deps.push(dep_id.to_owned());
                }
            }
            entries.insert(
                id.clone(),
                AssetEntry {
                    id,
                    path,
                    version: version.to_ascii_lowercase(),
                    bytes,
                    kind,
                    deps,
                },
            );
        }
        // Verify all declared dependency IDs exist in the manifest.
        for entry in entries.values() {
            for dep in &entry.deps {
                if !entries.contains_key(dep) {
                    return Err(AssetPackError::InvalidManifest(format!(
                        "asset '{}' depends on unknown id '{}'",
                        entry.id, dep
                    )));
                }
            }
        }
        Ok(Self {
            version: ASSET_MANIFEST_VERSION,
            entries,
        })
    }

    pub fn to_json(&self) -> String {
        let mut out = format!("{{\"version\":{},\"entries\":[", self.version);
        for (i, entry) in self.entries.values().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"id\":");
            push_json_string(&mut out, &entry.id);
            out.push_str(",\"path\":");
            push_json_string(&mut out, &entry.path);
            out.push_str(",\"version\":");
            push_json_string(&mut out, &entry.version);
            out.push_str(",\"bytes\":");
            out.push_str(&entry.bytes.to_string());
            out.push_str(",\"kind\":");
            push_json_string(&mut out, &entry.kind);
            out.push_str(",\"deps\":[");
            for (j, dep) in entry.deps.iter().enumerate() {
                if j > 0 {
                    out.push(',');
                }
                push_json_string(&mut out, dep);
            }
            out.push_str("]}");
        }
        out.push_str("]}");
        out
    }
}

fn req_str(
    obj: &BTreeMap<String, JsonValue>,
    field: &str,
    idx: usize,
) -> Result<String, AssetPackError> {
    obj.get(field)
        .and_then(JsonValue::as_str)
        .map(str::to_owned)
        .ok_or_else(|| AssetPackError::InvalidManifest(format!("entries[{idx}].{field} required")))
}

pub fn validate_id(id: &str) -> Result<(), AssetPackError> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'/'))
        || id.starts_with('/')
        || id.ends_with('/')
        || id.contains("..")
    {
        return Err(AssetPackError::InvalidManifest(format!(
            "invalid asset id '{id}'"
        )));
    }
    Ok(())
}

pub fn validate_rel_path(path: &str) -> Result<(), String> {
    if path.is_empty() || path.contains('\0') || path.contains('\\') || path.starts_with('/') {
        return Err(format!("unsafe relative path '{path}'"));
    }
    let p = Path::new(path);
    let mut count = 0usize;
    for comp in p.components() {
        match comp {
            Component::Normal(_) => count += 1,
            _ => return Err(format!("unsafe path component in '{path}'")),
        }
    }
    if count == 0 {
        return Err(format!("empty relative path '{path}'"));
    }
    Ok(())
}

/// FIPS 180-4 SHA-256 hex digest (zero external crates).
pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (data.len() as u64) * 8;
    let mut padded = Vec::with_capacity((data.len() + 9).div_ceil(64) * 64);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in padded.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (slot, delta) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
            *slot = slot.wrapping_add(delta);
        }
    }
    let mut hex = String::with_capacity(64);
    for word in h {
        use fmt::Write as _;
        let _ = write!(&mut hex, "{word:08x}");
    }
    hex
}

fn push_json_string(out: &mut String, s: &str) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                use fmt::Write as _;
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

// Minimal strict JSON parser for zero-dependency manifest loading in tide3d core.
#[derive(Debug, Clone)]
enum JsonValue {
    Null,
    Bool,
    Int(u64),
    Str(String),
    Array(Vec<JsonValue>),
    Object(BTreeMap<String, JsonValue>),
}

impl JsonValue {
    fn as_object(&self) -> Option<&BTreeMap<String, JsonValue>> {
        match self {
            Self::Object(o) => Some(o),
            _ => None,
        }
    }
    fn as_array(&self) -> Option<&[JsonValue]> {
        match self {
            Self::Array(a) => Some(a),
            _ => None,
        }
    }
    fn as_str(&self) -> Option<&str> {
        match self {
            Self::Str(s) => Some(s),
            _ => None,
        }
    }
    fn as_u64(&self) -> Option<u64> {
        match self {
            Self::Int(n) => Some(*n),
            _ => None,
        }
    }
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> JsonParser<'a> {
    fn new(input: &'a str) -> Self {
        Self {
            bytes: input.as_bytes(),
            pos: 0,
        }
    }

    fn parse_all(&mut self) -> Result<JsonValue, String> {
        self.skip_ws();
        let val = self.parse_value(0)?;
        self.skip_ws();
        if self.pos != self.bytes.len() {
            return Err("trailing characters after JSON root".into());
        }
        Ok(val)
    }

    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() && self.bytes[self.pos].is_ascii_whitespace() {
            self.pos += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn parse_value(&mut self, depth: usize) -> Result<JsonValue, String> {
        if depth > 32 {
            return Err("JSON nesting too deep".into());
        }
        self.skip_ws();
        match self.peek() {
            Some(b'{') => self.parse_object(depth + 1),
            Some(b'[') => self.parse_array(depth + 1),
            Some(b'"') => self.parse_string().map(JsonValue::Str),
            Some(b'0'..=b'9') => self.parse_u64().map(JsonValue::Int),
            Some(b't') => self.expect_lit(b"true", JsonValue::Bool),
            Some(b'f') => self.expect_lit(b"false", JsonValue::Bool),
            Some(b'n') => self.expect_lit(b"null", JsonValue::Null),
            _ => Err(format!("unexpected byte at offset {}", self.pos)),
        }
    }

    fn expect_lit(&mut self, lit: &[u8], val: JsonValue) -> Result<JsonValue, String> {
        if self.bytes[self.pos..].starts_with(lit) {
            self.pos += lit.len();
            Ok(val)
        } else {
            Err(format!("invalid literal at offset {}", self.pos))
        }
    }

    fn parse_u64(&mut self) -> Result<u64, String> {
        let start = self.pos;
        while self.pos < self.bytes.len() && self.bytes[self.pos].is_ascii_digit() {
            self.pos += 1;
        }
        let s = std::str::from_utf8(&self.bytes[start..self.pos]).map_err(|e| e.to_string())?;
        s.parse::<u64>().map_err(|e| e.to_string())
    }

    fn parse_string(&mut self) -> Result<String, String> {
        if self.peek() != Some(b'"') {
            return Err("expected '\"'".into());
        }
        self.pos += 1;
        let mut out = String::new();
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            self.pos += 1;
            match b {
                b'"' => return Ok(out),
                b'\\' => {
                    let esc = *self
                        .bytes
                        .get(self.pos)
                        .ok_or_else(|| "unterminated escape".to_owned())?;
                    self.pos += 1;
                    match esc {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'b' => out.push('\u{0008}'),
                        b'f' => out.push('\u{000c}'),
                        b'u' => {
                            if self.pos + 4 > self.bytes.len() {
                                return Err("truncated \\u escape".into());
                            }
                            let hex = std::str::from_utf8(&self.bytes[self.pos..self.pos + 4])
                                .map_err(|e| e.to_string())?;
                            let code = u32::from_str_radix(hex, 16).map_err(|e| e.to_string())?;
                            let ch =
                                char::from_u32(code).ok_or_else(|| "invalid unicode".to_owned())?;
                            out.push(ch);
                            self.pos += 4;
                        }
                        _ => return Err("invalid JSON escape".into()),
                    }
                }
                b if b < 0x20 => return Err("unescaped control character".into()),
                _ => {
                    self.pos -= 1;
                    let rest =
                        std::str::from_utf8(&self.bytes[self.pos..]).map_err(|e| e.to_string())?;
                    let ch = rest
                        .chars()
                        .next()
                        .ok_or_else(|| "unexpected EOF".to_owned())?;
                    out.push(ch);
                    self.pos += ch.len_utf8();
                }
            }
        }
        Err("unterminated string".into())
    }

    fn parse_array(&mut self, depth: usize) -> Result<JsonValue, String> {
        self.pos += 1; // '['
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(JsonValue::Array(items));
        }
        loop {
            items.push(self.parse_value(depth)?);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    return Ok(JsonValue::Array(items));
                }
                _ => return Err("expected ',' or ']'".into()),
            }
        }
    }

    fn parse_object(&mut self, depth: usize) -> Result<JsonValue, String> {
        self.pos += 1; // '{'
        let mut map = BTreeMap::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(JsonValue::Object(map));
        }
        loop {
            self.skip_ws();
            let key = self.parse_string()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err("expected ':'".into());
            }
            self.pos += 1;
            let val = self.parse_value(depth)?;
            map.insert(key, val);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(JsonValue::Object(map));
                }
                _ => return Err("expected ',' or '}'".into()),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_standard_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn asset_pack_reads_verifies_and_reports_missing_ids() {
        let dir = std::env::temp_dir().join(format!(
            "tide-asset-pack-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(dir.join("assets")).unwrap();
        let shared = b"shared-masonry-png";
        let east = b"east-depot-glb";
        fs::write(dir.join("assets/shared.png"), shared).unwrap();
        let manifest_json = format!(
            "{{\"version\":1,\"entries\":[\
              {{\"id\":\"shared-tex\",\"path\":\"assets/shared.png\",\"version\":\"{}\",\"bytes\":{},\"kind\":\"texture\",\"deps\":[]}},\
              {{\"id\":\"east-glb\",\"path\":\"assets/east.glb\",\"version\":\"{}\",\"bytes\":{},\"kind\":\"model\",\"deps\":[\"shared-tex\"]}}\
            ]}}",
            sha256_hex(shared),
            shared.len(),
            sha256_hex(east),
            east.len()
        );
        fs::write(dir.join("asset-manifest.json"), manifest_json).unwrap();

        let pack = AssetPackReader::open_dir(&dir).unwrap();
        assert_eq!(pack.read("shared-tex").unwrap(), shared);
        let err = pack.read("east-glb").unwrap_err().to_string();
        assert!(err.starts_with("TIDE_ASSET_MISSING east-glb"), "got {err}");

        // Restore missing file and retry
        fs::write(dir.join("assets/east.glb"), east).unwrap();
        assert_eq!(pack.read("east-glb").unwrap(), east);

        let stats = pack.stats_snapshot();
        assert_eq!(stats["shared-tex"].requests, 1);
        assert_eq!(stats["shared-tex"].bytes_read, shared.len() as u64);
        assert_eq!(stats["east-glb"].requests, 2);
        assert_eq!(stats["east-glb"].failures, 1);
        assert_eq!(stats["east-glb"].bytes_read, east.len() as u64);
        assert!(stats["east-glb"].last_error.is_none());

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn manifest_rejects_path_traversal_and_unknown_deps() {
        let bad_path = r#"{"version":1,"entries":[{"id":"a","path":"../secret","version":"","bytes":1,"kind":"binary","deps":[]}]}"#;
        assert!(AssetManifest::parse_json(bad_path).is_err());
        let bad_dep = r#"{"version":1,"entries":[{"id":"a","path":"assets/a.bin","version":"","bytes":1,"kind":"binary","deps":["missing"]}]}"#;
        assert!(AssetManifest::parse_json(bad_dep).is_err());
    }
}
