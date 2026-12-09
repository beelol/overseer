//! Local HTTP stand-ins for GitHub (AC-329, the recipes RFC): Git's smart HTTP protocol behind a
//! login, and plain file downloads with optional redirects. Loopback only; tests never reach the
//! network.
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use std::{
    collections::BTreeMap,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::PathBuf,
    process::{Command, Stdio},
    sync::{Arc, Mutex},
};

struct Request {
    method: String,
    target: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}
impl Request {
    fn header(&self, k: &str) -> Option<String> {
        self.headers.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone())
    }
}
fn read_request(stream: &TcpStream) -> Option<Request> {
    let mut reader = BufReader::new(stream.try_clone().ok()?);
    let mut start = String::new();
    reader.read_line(&mut start).ok()?;
    let mut headers = Vec::new();
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" { break; }
        let (k, v) = line.trim_end().split_once(':').unwrap_or(("", ""));
        headers.push((k.trim().to_ascii_lowercase(), v.trim().to_string()));
    }
    let mut req = Request { method: start.split(' ').next().unwrap_or("GET").to_string(), target: start.split(' ').nth(1).unwrap_or("/").to_string(), headers, body: Vec::new() };
    if let Some(len) = req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        req.body.resize(len, 0);
        reader.read_exact(&mut req.body).ok()?;
    } else if req.header("transfer-encoding").is_some_and(|t| t.contains("chunked")) {
        loop {
            let mut size = String::new();
            reader.read_line(&mut size).ok()?;
            let n = usize::from_str_radix(size.trim(), 16).unwrap_or(0);
            let mut chunk = vec![0; n + 2];
            reader.read_exact(&mut chunk).ok()?;
            if n == 0 { break; }
            req.body.extend_from_slice(&chunk[..n]);
        }
    }
    Some(req)
}
fn listen(handle: impl Fn(Request, &mut TcpStream) + Send + Sync + 'static) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let handle = Arc::new(handle);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let handle = handle.clone();
            std::thread::spawn(move || {
                let mut stream = stream;
                if let Some(req) = read_request(&stream) { handle(req, &mut stream); }
            });
        }
    });
    format!("http://127.0.0.1:{port}")
}

/// Serves `root` (holding `owner/repo.git` folders) over Git's smart HTTP protocol. Every request
/// needs `Authorization: Basic x-access-token:<token>`; `seen` records whether each one had it.
pub fn git(root: PathBuf, token: &'static str) -> (String, Arc<Mutex<Vec<bool>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    let base = listen(move |req, stream| {
        let authorized = req.header("authorization") == Some(format!("Basic {}", B64.encode(format!("x-access-token:{token}"))));
        log.lock().unwrap().push(authorized);
        if !authorized {
            let _ = stream.write_all(b"HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm=\"fixture\"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            return;
        }
        let (path, query) = req.target.split_once('?').unwrap_or((&req.target, ""));
        let mut cgi = Command::new("git");
        cgi.arg("http-backend").env_clear().env("PATH", std::env::var("PATH").unwrap_or_default())
            .env("GIT_PROJECT_ROOT", &root).env("GIT_HTTP_EXPORT_ALL", "1")
            .env("REQUEST_METHOD", &req.method).env("PATH_INFO", path)
            .env("QUERY_STRING", query).env("CONTENT_LENGTH", req.body.len().to_string())
            .env("REMOTE_ADDR", "127.0.0.1")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        for (h, env) in [("content-type", "CONTENT_TYPE"), ("git-protocol", "GIT_PROTOCOL"), ("content-encoding", "HTTP_CONTENT_ENCODING")] {
            if let Some(v) = req.header(h) { cgi.env(env, v); }
        }
        let mut child = cgi.spawn().unwrap();
        child.stdin.take().unwrap().write_all(&req.body).unwrap();
        let out = child.wait_with_output().unwrap().stdout;
        let split = out.windows(4).position(|w| w == b"\r\n\r\n").map(|p| (p, 4))
            .or_else(|| out.windows(2).position(|w| w == b"\n\n").map(|p| (p, 2))).unwrap_or((0, 0));
        let head = String::from_utf8_lossy(&out[..split.0]).to_string();
        let status = head.lines().find_map(|l| l.strip_prefix("Status: ")).unwrap_or("200 OK").to_string();
        let mut reply = format!("HTTP/1.1 {status}\r\n");
        for line in head.lines().filter(|l| !l.starts_with("Status:")) { reply.push_str(line.trim_end()); reply.push_str("\r\n"); }
        reply.push_str(&format!("Content-Length: {}\r\nConnection: close\r\n\r\n", out.len() - split.0 - split.1));
        let _ = stream.write_all(reply.as_bytes());
        let _ = stream.write_all(&out[split.0 + split.1..]);
    });
    (base, seen)
}

/// Serves the files under `root` at their paths (`/host/path`), and answers each path in
/// `redirects` with a 302 to its location. Records every path asked for.
pub fn files(root: PathBuf, redirects: BTreeMap<String, String>) -> (String, Arc<Mutex<Vec<String>>>) {
    files_holding(root, redirects, Arc::default())
}

/// `files`, answering a path listed in `held` only once the test takes it out of the list.
pub fn files_holding(root: PathBuf, redirects: BTreeMap<String, String>, held: Arc<Mutex<Vec<String>>>) -> (String, Arc<Mutex<Vec<String>>>) {
    let asked = Arc::new(Mutex::new(Vec::new()));
    let log = asked.clone();
    let base = listen(move |req, stream| {
        let path = req.target.split('?').next().unwrap_or("/").to_string();
        log.lock().unwrap().push(path.clone());
        while held.lock().unwrap().contains(&path) {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        if let Some(location) = redirects.get(&path) {
            let _ = stream.write_all(format!("HTTP/1.1 302 Found\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes());
            return;
        }
        let file = root.join(path.trim_start_matches('/'));
        match std::fs::read(&file) {
            Ok(bytes) if !path.contains("..") => {
                let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", bytes.len()).as_bytes());
                let _ = stream.write_all(&bytes);
            }
            _ => { let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); }
        }
    });
    (base, asked)
}
