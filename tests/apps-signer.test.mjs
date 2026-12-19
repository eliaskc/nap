import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SIGNER = join(ROOT, "containers", "signer");
const CLOUD_SIGN = join(ROOT, "scripts", "apps", "cloud-sign.py");

/** Runs a Python snippet with the signer's paths, failing the test with its stderr. */
function python(code) {
  const result = spawnSync("python3", ["-I", "-c", code], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, SIGNER_DIR: SIGNER, CLOUD_SIGN },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

// The helpers below import the signer's modules without the signing keys or cryptography:
// the checks run before anything is signed.

const STUB_ANDROID = `
import types
android = types.ModuleType("android")
android.BundleError = type("BundleError", (Exception,), {})
sys.modules["android"] = android
`;

const STUB_CRYPTO = `
for name in (
    "cryptography", "cryptography.x509", "cryptography.hazmat",
    "cryptography.hazmat.primitives", "cryptography.hazmat.primitives.hashes",
    "cryptography.hazmat.primitives.serialization",
    "cryptography.hazmat.primitives.serialization.pkcs7",
):
    module = types.ModuleType(name)
    sys.modules[name] = module
    parent, _, child = name.rpartition(".")
    if parent:
        setattr(sys.modules[parent], child, module)
sys.modules["cryptography"].x509 = sys.modules["cryptography.x509"]
sys.modules["cryptography.hazmat"].primitives = sys.modules["cryptography.hazmat.primitives"]
primitives = sys.modules["cryptography.hazmat.primitives"]
primitives.hashes = sys.modules["cryptography.hazmat.primitives.hashes"]
serialization = sys.modules["cryptography.hazmat.primitives.serialization"]
serialization.pkcs7 = sys.modules["cryptography.hazmat.primitives.serialization.pkcs7"]
`;

test("signer safe_extract refuses a zip whose declared sizes exceed the cap", () => {
  python(`
import io, os, struct, sys, tempfile, types, zipfile
sys.path.insert(0, os.environ["SIGNER_DIR"])
${STUB_ANDROID}
import server

buf = io.BytesIO()
with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as archive:
    archive.writestr("Payload/App.app/Info.plist", b"x")
raw = bytearray(buf.getvalue())
central = raw.find(b"PK\\x01\\x02")
struct.pack_into("<I", raw, central + 24, server.MAX_UNCOMPRESSED_BYTES + 1)
with zipfile.ZipFile(io.BytesIO(raw)) as archive:
    root = tempfile.mkdtemp()
    try:
        server.safe_extract(archive, root)
    except server.BuildError as error:
        assert "unpacks to more than" in str(error), error
    else:
        raise AssertionError("the archive was extracted")
    assert os.listdir(root) == []
`);
});

test("signer safe_extract refuses too many entries and symlinks", () => {
  python(`
import io, os, sys, tempfile, types, zipfile
sys.path.insert(0, os.environ["SIGNER_DIR"])
${STUB_ANDROID}
import server

buf = io.BytesIO()
with zipfile.ZipFile(buf, "w") as archive:
    for name in ("a", "b", "c"):
        archive.writestr(name, b"x")
server.MAX_ENTRIES = 2
with zipfile.ZipFile(io.BytesIO(buf.getvalue())) as archive:
    try:
        server.safe_extract(archive, tempfile.mkdtemp())
    except server.BuildError as error:
        assert "more than 2 entries" in str(error), error
    else:
        raise AssertionError("too many entries were extracted")

buf = io.BytesIO()
with zipfile.ZipFile(buf, "w") as archive:
    info = zipfile.ZipInfo("Payload/App.app/link")
    info.external_attr = 0o120777 << 16
    archive.writestr(info, "../outside")
with zipfile.ZipFile(io.BytesIO(buf.getvalue())) as archive:
    try:
        server.safe_extract(archive, tempfile.mkdtemp())
    except server.BuildError as error:
        assert str(error) == "Symlinks are not allowed: Payload/App.app/link", error
    else:
        raise AssertionError("a symlink was extracted")
`);
});

test("signer safe_extract stops streaming once the running budget is exceeded", () => {
  python(`
import copy, io, os, sys, tempfile, types, zipfile
sys.path.insert(0, os.environ["SIGNER_DIR"])
${STUB_ANDROID}
import server

buf = io.BytesIO()
with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as archive:
    archive.writestr("a", b"x" * 60)
    archive.writestr("b", b"x" * 60)

class LyingArchive:
    """The directory says each entry is 50 bytes; the entries still yield 60."""
    def __init__(self, archive):
        self.archive = archive
    def infolist(self):
        infos = []
        for info in self.archive.infolist():
            copy_info = copy.copy(info)
            copy_info.file_size = 50
            infos.append(copy_info)
        return infos
    def open(self, member):
        return self.archive.open(member.filename)

server.MAX_UNCOMPRESSED_BYTES = 100
with zipfile.ZipFile(io.BytesIO(buf.getvalue())) as archive:
    root = tempfile.mkdtemp()
    try:
        server.safe_extract(LyingArchive(archive), root)
    except server.BuildError as error:
        assert "unpacks to more than" in str(error), error
    else:
        raise AssertionError("the archive was extracted past the budget")
`);
});

test("signer extensions refuses more than four app extensions", () => {
  python(`
import os, plistlib, sys, tempfile, types
sys.path.insert(0, os.environ["SIGNER_DIR"])
${STUB_ANDROID}
import server

root = tempfile.mkdtemp()
app = os.path.join(root, "App.app")
plugins = os.path.join(app, "PlugIns")
os.makedirs(plugins)
for index in range(5):
    ext = os.path.join(plugins, f"Ext{index}.appex")
    os.makedirs(ext)
    with open(os.path.join(ext, "Info.plist"), "wb") as handle:
        plistlib.dump({"CFBundleIdentifier": f"com.example.nap.ext{index}"}, handle)
try:
    server.extensions(app, {"CFBundleIdentifier": "com.example.nap"})
except server.BuildError as error:
    assert str(error) == "The build has more than 4 app extensions", error
else:
    raise AssertionError("five extensions were accepted")
`);
});

test("Android sign_bundle refuses declared sizes and entries over the caps", () => {
  python(`
import io, os, struct, sys, types, zipfile
sys.path.insert(0, os.environ["SIGNER_DIR"])
${STUB_CRYPTO}
import android

buf = io.BytesIO()
with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as archive:
    archive.writestr("base/manifest/AndroidManifest.xml", b"x")
    archive.writestr("BundleConfig.pb", b"x")
raw = bytes(buf.getvalue())
central = raw.find(b"PK\\x01\\x02")
lying = bytearray(raw)
struct.pack_into("<I", lying, central + 24, android.MAX_UNCOMPRESSED_BYTES + 1)
try:
    android.sign_bundle(bytes(lying), "com.example.nap", "1", "")
except android.BundleError as error:
    assert "unpacks to more than" in str(error), error
else:
    raise AssertionError("a bundle over the cap was accepted")

android.MAX_ENTRIES = 1
try:
    android.sign_bundle(raw, "com.example.nap", "1", "")
except android.BundleError as error:
    assert "more than 1 entries" in str(error), error
else:
    raise AssertionError("a bundle with too many entries was accepted")
`);
});

test("Android _entry_bytes enforces a running budget", () => {
  python(`
import io, os, sys, types, zipfile
sys.path.insert(0, os.environ["SIGNER_DIR"])
${STUB_CRYPTO}
import android

buf = io.BytesIO()
with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as archive:
    archive.writestr("entry", b"x" * 1000)
with zipfile.ZipFile(io.BytesIO(buf.getvalue())) as archive:
    info = archive.infolist()[0]
    assert len(android._entry_bytes(archive, info, 1000)) == 1000
    try:
        android._entry_bytes(archive, info, 999)
    except android.BundleError as error:
        assert "unpacks to more than" in str(error), error
    else:
        raise AssertionError("an entry over the budget was read")
`);
});

test("cloud-sign safe_extract refuses symlinks, unsafe paths and sizes over the caps", () => {
  python(`
import importlib.util, io, os, stat, struct, tempfile, zipfile

spec = importlib.util.spec_from_file_location("cloud_sign", os.environ["CLOUD_SIGN"])
cloud_sign = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cloud_sign)

work = tempfile.mkdtemp()

def refused(path, message=None, out="out"):
    root = os.path.join(work, out)
    try:
        cloud_sign.safe_extract(path, root)
    except cloud_sign.SigningError as error:
        if message is not None:
            assert str(error) == message, error
        assert not os.path.exists(root), "extracted before refusing"
        return str(error)
    raise AssertionError(f"accepted {path}")

path = os.path.join(work, "symlink.zip")
with zipfile.ZipFile(path, "w") as archive:
    info = zipfile.ZipInfo("Payload/App.app/Info.plist")
    info.external_attr = 0o120777 << 16
    archive.writestr(info, "/etc/passwd")
refused(path, "Symlinks are not allowed: Payload/App.app/Info.plist")

path = os.path.join(work, "path.zip")
with zipfile.ZipFile(path, "w") as archive:
    archive.writestr("../outside", b"x")
refused(path, "Unsafe path in the zip: ../outside")

path = os.path.join(work, "big.zip")
with zipfile.ZipFile(path, "w") as archive:
    archive.writestr("Payload/App.app/Info.plist", b"x")
raw = bytearray(open(path, "rb").read())
central = raw.find(b"PK\\x01\\x02")
struct.pack_into("<I", raw, central + 24, cloud_sign.MAX_UNCOMPRESSED_BYTES + 1)
open(path, "wb").write(raw)
refused(path, "The zip unpacks to more than 1024 MB")

cloud_sign.MAX_ENTRIES = 1
path = os.path.join(work, "many.zip")
with zipfile.ZipFile(path, "w") as archive:
    archive.writestr("a", b"x")
    archive.writestr("b", b"x")
refused(path, "The zip has more than 1 entries")
cloud_sign.MAX_ENTRIES = 50_000

path = os.path.join(work, "good.zip")
info = zipfile.ZipInfo("Payload/App.app/App")
info.external_attr = 0o100755 << 16
with zipfile.ZipFile(path, "w") as archive:
    archive.writestr(info, b"binary")
    archive.writestr("Payload/App.app/Info.plist", b"plist")
root = os.path.join(work, "good")
cloud_sign.safe_extract(path, root)
assert open(os.path.join(root, "Payload/App.app/App"), "rb").read() == b"binary"
assert os.stat(os.path.join(root, "Payload/App.app/App")).st_mode & stat.S_IXUSR
`);
});

test("cloud-sign prepare refuses to rewrite through a symlinked Info.plist", () => {
  python(`
import importlib.util, os, plistlib, tempfile

spec = importlib.util.spec_from_file_location("cloud_sign", os.environ["CLOUD_SIGN"])
cloud_sign = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cloud_sign)

work = tempfile.mkdtemp()
app = os.path.join(work, "App.app")
os.makedirs(app)
outside = os.path.join(work, "outside.plist")
with open(outside, "wb") as handle:
    plistlib.dump({"CFBundleIdentifier": "keep.me"}, handle)
before = open(outside, "rb").read()
os.symlink(outside, os.path.join(app, "Info.plist"))
try:
    cloud_sign.prepare(app, {"bundleId": "com.example.nap", "buildNumber": 1})
except cloud_sign.SigningError as error:
    assert str(error) == "The app has no Info.plist", error
else:
    raise AssertionError("prepare followed the Info.plist symlink")
assert open(outside, "rb").read() == before
`);
});
