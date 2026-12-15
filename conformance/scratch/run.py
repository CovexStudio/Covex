#!/usr/bin/env python3
"""Compile every scratch .sil with the pinned silverc and with POST /compile (read-only). Test only."""
import json, re, time, subprocess, sys, os, hashlib, urllib.request, glob
HERE = os.path.dirname(os.path.abspath(__file__))
SILVERC = "/usr/local/bin/silverc"
WANT = "1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f"
PK = list(bytes.fromhex("0f0fb9a244ad31a369ee02b7abfbbb0bfa3812b9a39ed93346d03d67d412d177"))

def ctor_for(src):
    m = re.search(r"contract\s+\w+\s*\(([^)]*)\)", src)
    out = []
    if not m or not m.group(1).strip():
        return out
    for p in m.group(1).split(","):
        t, name = p.strip().rsplit(None, 1)
        if t == "pubkey":
            out.append({"kind": "bytes", "value": PK, "data": PK})
        elif t in ("int", "temporal"):
            v = 2 if name in ("max_ins", "max_outs") else 7
            if name in ("den", "winTotal", "allTotal"): v = 10
            out.append({"kind": "int", "value": v, "data": v})
        elif t == "bool":
            out.append({"kind": "bool", "value": True, "data": True})
        else:
            mm = re.match(r"byte\[(\d+)\]", t)
            n = int(mm.group(1)) if mm else 4
            out.append({"kind": "bytes", "value": [1] * n, "data": [1] * n})
    return out

def main():
    h = hashlib.sha256(open(SILVERC, "rb").read()).hexdigest()
    if h != WANT:
        print("silverc hash mismatch", h); sys.exit(2)
    results = []
    for f in sorted(glob.glob(os.path.join(HERE, "*.sil"))):
        src = open(f).read()
        ctor = ctor_for(src)
        cpath = f[:-4] + ".ctor.json"
        json.dump(ctor, open(cpath, "w"))
        p = subprocess.run([SILVERC, f, "--ctor", cpath, "-c"], capture_output=True, text=True, timeout=60)
        r = {"file": os.path.basename(f), "silverc_exit": p.returncode}
        if p.returncode == 0:
            art = json.loads(p.stdout)
            (cname, c), = art["contracts"].items()
            r["bytecode_len"] = len(c["compiled"]["bytecode"])
            r["entries"] = {k: [x["name"] + ":" + json.dumps(x["type"], separators=(",", ":")) for x in v.get("params", [])] for k, v in c.get("entries", {}).items()}
            r["state_fields"] = [x.get("name") for x in c.get("runtime_state", {}).get("fields", [])]
            r["state_span"] = c["compiled"].get("state_span")
            r["extra_keys"] = sorted(set(c.keys()) - {"source_path", "runtime_state", "entries", "compiled"})
        else:
            r["silverc_error"] = (p.stderr or p.stdout).strip().splitlines()[-6:]
        try:
            body = json.dumps({"source": src, "constructor_args": ctor}).encode()
            req = urllib.request.Request("http://127.0.0.1:3006/compile", data=body, headers={"content-type": "application/json"})
            for attempt in range(8):
                try:
                    resp = urllib.request.urlopen(req, timeout=60); code = resp.status; js = json.loads(resp.read())
                except urllib.error.HTTPError as e:
                    code = e.code; js = json.loads(e.read() or b"{}")
                if code != 429: break
                time.sleep(15)
            time.sleep(4)
            r["api_status"] = code
            r["api_success"] = js.get("success")
            r["api_bytecode_len"] = js.get("bytecode_len")
            r["api_keys"] = sorted(js.keys())
            abi = js.get("abi")
            r["api_abi_entries"] = [e.get("name") for e in abi] if isinstance(abi, list) else (sorted(abi.keys()) if isinstance(abi, dict) else None)
            if not js.get("success"):
                r["api_error"] = (js.get("compiler_message") or js.get("error") or "")[:300]
        except Exception as e:
            r["api_error"] = "request failed: %s" % e
        results.append(r)
    json.dump(results, open(os.path.join(HERE, "results.json"), "w"), indent=1)
    for r in results:
        print(r["file"], "silverc", "OK" if r["silverc_exit"] == 0 else "FAIL", r.get("bytecode_len", ""), "| api", r.get("api_status"), r.get("api_success"), r.get("api_bytecode_len", ""))
        if r["silverc_exit"]: print("   ", " / ".join(r["silverc_error"])[:400])
        if r.get("api_error"): print("    api:", r["api_error"][:300])

if __name__ == "__main__":
    main()
