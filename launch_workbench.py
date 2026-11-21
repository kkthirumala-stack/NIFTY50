#!/usr/bin/env python3
import json
import os
import socket
import threading
import time
import urllib.request
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
JOURNAL_PATH = os.path.join(BASE_DIR, "paper_journal.json")

FALLBACK_NSE = {
    "source": "NSE Closing Snapshot (29-Dec-2026)",
    "spot": 25144.30,
    "quotes": {
        "25000_PE": 334.70, "24600_PE": 218.75, "24400_PE": 173.25,
        "23800_PE": 93.00,  "23300_PE": 58.00,  "22800_PE": 45.00,
        "25300_CE": 468.50, "25700_CE": 293.40, "25900_CE": 224.60,
        "26500_CE": 94.50,  "27000_CE": 47.45,  "27500_CE": 25.50
    }
}

def fetch_nse_live():
    try:
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept": "application/json,text/plain,*/*",
            "Referer": "https://www.nseindia.com/option-chain"
        }
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())
        req_home = urllib.request.Request("https://www.nseindia.com", headers=headers)
        opener.open(req_home, timeout=5)
        req_api = urllib.request.Request("https://www.nseindia.com/api/option-chain-indices?symbol=NIFTY", headers=headers)
        with opener.open(req_api, timeout=8) as resp:
            raw = json.loads(resp.read().decode("utf-8"))
        spot = float(raw["records"]["underlyingValue"])
        quotes = {}
        for row in raw["records"]["data"]:
            if row.get("expiryDate") == "29-Dec-2026":
                k = int(row["strikePrice"])
                if "PE" in row and row["PE"].get("lastPrice"):
                    quotes[f"{k}_PE"] = float(row["PE"]["lastPrice"])
                if "CE" in row and row["CE"].get("lastPrice"):
                    quotes[f"{k}_CE"] = float(row["CE"]["lastPrice"])
        if quotes:
            return {"source": "NSE Live API (29-Dec-2026)", "spot": spot, "quotes": quotes}
    except Exception:
        pass
    return FALLBACK_NSE

class WorkbenchHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=BASE_DIR, **kwargs)

    def _send_json(self, payload, status=200):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/" or self.path == "":
            self.path = "/workbench.html"
            return super().do_GET()
        if self.path == "/api/nse":
            return self._send_json(fetch_nse_live())
        if self.path == "/api/journal":
            if os.path.exists(JOURNAL_PATH):
                with open(JOURNAL_PATH, "r", encoding="utf-8") as f:
                    return self._send_json(json.load(f))
            return self._send_json([])
        if self.path == "/api/shutdown":
            self._send_json({"status": "shutting_down"})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        return super().do_GET()

    def do_POST(self):
        if self.path == "/api/journal":
            length = int(self.headers.get("Content-Length", 0))
            data = json.loads(self.rfile.read(length).decode("utf-8") or "[]")
            with open(JOURNAL_PATH, "w", encoding="utf-8") as f:
                json.dump(data, f, indent=2)
            return self._send_json({"saved": True})
        self.send_error(404)

    def log_message(self, format, *args):
        pass

def find_open_port():
    # Bind to port 0 so Windows/macOS/Linux assigns a guaranteed unreserved free port
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]

def main():
    port = find_open_port()
    server = ThreadingHTTPServer(("127.0.0.1", port), WorkbenchHandler)
    url = f"http://127.0.0.1:{port}/workbench.html"
    print("=" * 60)
    print("  NIFTY 12-Leg Options Workbench (Zero-Config Port Mode)")
    print(f"  Running on free OS port: {port}")
    print(f"  URL: {url}")
    print("  Keep this window open while using the browser.")
    print("  Click 'Stop Server' in the webpage or press Ctrl+C to exit.")
    print("=" * 60)
    threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        print("Server stopped cleanly.")

if __name__ == "__main__":
    main()
