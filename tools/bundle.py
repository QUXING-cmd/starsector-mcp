"""Assemble an offline release from an explicit file set, without packaging local sources."""
import hashlib
import json
import os
from pathlib import Path
import re
import zipfile

root = Path(__file__).resolve().parents[1]
os.chdir(root)
pkg = json.loads(Path("package.json").read_text("utf8"))
lock = json.loads(Path("package-lock.json").read_text("utf8"))
assert lock["version"] == pkg["version"]
name = pkg["name"] + "-" + pkg["version"]
out = Path("releases")
out.mkdir(exist_ok=True)
archive = out / (name + "-offline.zip")
files = {}
notices = []
def include(p):
    if p.is_symlink() or not p.resolve().is_relative_to(root):
        raise ValueError(p)
    data = p.read_bytes()
    if re.search(rb'(?i)([a-z]:[\\/]+(?:Users[\\/]+Administrator|starsector-mcp|Starsector[\\/]+starsector-core)|config\.local\.json"\s*:\s*")', data):
        raise ValueError(f"private source path in {p}")
    files[p.as_posix()] = data

for p in Path("src").rglob("*.ts"):
    include(Path("dist") / p.relative_to("src").with_suffix(".js"))
for folder in ["knowledge", "examples/demo"]:
    for p in Path(folder).rglob("*"):
        if p.is_file() and not any(s.startswith(".") for s in p.parts):
            if p.suffix not in {".md",".java",".csv",".variant",".wpn",".ship",".proj",".system",".json"}:
                raise ValueError(p)
            include(p)
for rel in ["LICENSE","NOTICE.md","examples/demo.config.json","docs/data.md","docs/offline.md","docs/agent.md","docs/diagnostics.md","docs/campaign.md"]:
    include(Path(rel))
files["README.md"] = Path("docs/offline.md").read_bytes()
runtime = {k:v for k,v in pkg.items() if k not in {"scripts","devDependencies"}}
runtime["scripts"] = {"start":"node dist/mcp/server.js","audit:kb":"node dist/cli/audit.js","cache:rebuild":"node dist/cli/rebuild.js"}
files["package.json"]=(json.dumps(runtime,indent=2)+"\n").encode()
for key, dep in lock["packages"].items():
    if not key or dep.get("dev"):
        continue
    base=Path(key)
    assert key.startswith("node_modules/") and not base.is_symlink()
    meta=json.loads((base/"package.json").read_text("utf8"))
    assert meta["version"]==dep["version"]
    licenses=[]
    for p in base.rglob("*"):
        rel=p.relative_to(base)
        if not p.is_file() or "node_modules" in rel.parts:
            continue
        legal=p.name.lower().startswith(("license","licence","notice","copying","copyright"))
        if legal: licenses.append(p.as_posix())
        if not legal:
            if any(s.lower() in {".git","test","tests","__tests__","examples","docs","benchmarks","prebuilds","debug"} for s in rel.parts):continue
            if p.suffix.lower() not in {".js",".mjs",".cjs",".json",".wasm"}:continue
            if meta["name"]=="tree-sitter-java" and rel.as_posix() not in {"tree-sitter-java.wasm","package.json"}:continue
        include(p)
    if not licenses: raise ValueError('missing notices '+key)
    notices.append({"name":meta["name"],"version":meta["version"],"license":dep["license"],"files":licenses})
files["THIRD_PARTY.json"]=json.dumps(notices,indent=2).encode()
for path in files:
    if re.search(r'(^|/)(\.local|\.env|config\.local\.json|starfarer\.api\.zip|[^/]+\.(log|gz|jar|exe|node|map))($|/)',path,re.I):
        raise ValueError(path)
files["MANIFEST.sha256"]="".join(hashlib.sha256(v).hexdigest()+"  "+k+"\n" for k,v in sorted(files.items())).encode()
tmp=archive.with_suffix(".tmp")
with zipfile.ZipFile(tmp,"w",compression=zipfile.ZIP_DEFLATED,compresslevel=7) as z:
    for k,v in sorted(files.items()):
        header=zipfile.ZipInfo(name+"/"+k,date_time=(2026,1,1,0,0,0))
        header.compress_type=zipfile.ZIP_DEFLATED
        header.external_attr=0o100644 << 16
        z.writestr(header,v)
with zipfile.ZipFile(tmp) as z:
    assert z.testzip() is None and len(z.namelist())==len(files)
    for k,v in files.items():
        assert z.read(name+"/"+k)==v
tmp.replace(archive)
sha=hashlib.sha256(archive.read_bytes()).hexdigest()
archive.with_suffix(".zip.sha256").write_text(sha+"  "+archive.name+"\n",encoding="ascii")
print(archive,len(files),"files",len(notices),"packages",archive.stat().st_size,"bytes",sha)
