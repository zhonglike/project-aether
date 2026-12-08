"""Project Aether 2.0 backend — FastAPI + SQLite + Core Host orchestration.

Bind: 127.0.0.1 only (localhost product). API auth: X-Aether-Token header
equals the backend token (data dir, 0600). Actor binding: the API token
authenticates the local session; actor defaults to 'owner'. Additional actor
tokens may be configured via AETHER_ACTOR_TOKENS (JSON {actor: token}).
"""
import os
import secrets
import uuid
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from .db import Database
from .host_manager import HostCloseError, HostManager, REPO_ROOT, resolve_host_command
from .ipc import IpcError

DATA_DIR = Path(os.environ.get("AETHER_DATA_DIR", Path(__file__).resolve().parents[3] / "data"))
DEV_MODE = os.environ.get("AETHER_DEV", "1") == "1"


def load_or_create_token() -> str:
    p = DATA_DIR / "backend-token"
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if p.exists():
        return p.read_text().strip()
    token = secrets.token_hex(24)
    p.write_text(token)
    os.chmod(p, 0o600)
    return token


TOKEN = load_or_create_token()
ACTOR_TOKENS: dict[str, str] = {}
_env_actor_tokens = os.environ.get("AETHER_ACTOR_TOKENS")
if _env_actor_tokens:
    import json as _json
    ACTOR_TOKENS = _json.loads(_env_actor_tokens)

db = Database(DATA_DIR / "aether.db")
hosts = HostManager(DATA_DIR, TOKEN)

from contextlib import asynccontextmanager


@asynccontextmanager
async def lifespan(_app: FastAPI):
    yield
    hosts.shutdown()


app = FastAPI(title="Aether Backend", version="0.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def authenticate(x_aether_token: str | None, x_aether_actor: str | None) -> str:
    """Return the bound actor for this session or raise 401."""
    if x_aether_actor and x_aether_actor != "owner":
        expected = ACTOR_TOKENS.get(x_aether_actor)
        if expected and x_aether_token == expected:
            return x_aether_actor
        raise HTTPException(status_code=401, detail="invalid actor token")
    if x_aether_token != TOKEN:
        raise HTTPException(status_code=401, detail="invalid token")
    return "owner"


def scene_or_404(scene_id: str) -> dict:
    scene = db.get_scene(scene_id)
    if not scene:
        raise HTTPException(status_code=404, detail="scene not found")
    return scene


def host_client(scene: dict, actor: str):
    try:
        return hosts.client_for(scene["project_id"], scene["id"], scene["name"], actor)
    except Exception as e:
        raise HTTPException(status_code=503, detail=f"core host unavailable: {e}")


def ipc_or_502(fn):
    try:
        return fn()
    except IpcError as e:
        raise HTTPException(status_code=502, detail=f"{e.code}: {e.message}")


# ---- models ---------------------------------------------------------------

class CreateProject(BaseModel):
    name: str


class CreateScene(BaseModel):
    name: str


class SubmitCommand(BaseModel):
    command: dict


class SubmitTransaction(BaseModel):
    transaction: dict


class UndoRequest(BaseModel):
    targetCommandId: str | None = None
    force: bool = False
    confirm: bool = False


class PermissionRequest(BaseModel):
    actor: str
    capability: str


class AssetUpload(BaseModel):
    name: str
    base64: str


class LibraryImport(BaseModel):
    name: str
    base64: str
    license: dict
    sourceKind: str | None = None
    sourceDetail: str | None = None
    tags: list[str] | None = None
    category: str | None = None


class LibrarySetLicense(BaseModel):
    license: dict
    note: str = "license updated"


class LibraryRecover(BaseModel):
    action: str = "adopt"


class LibrarySearchRemote(BaseModel):
    provider: str
    query: str = ""


class LibraryDownload(BaseModel):
    provider: str
    remote: dict
    license: dict


class LibraryExportCheck(BaseModel):
    commercial: bool = True


class GenerationCreate(BaseModel):
    kind: str
    providerId: str
    modelId: str
    prompt: str
    negativePrompt: str | None = None
    params: dict | None = None
    inputs: list | None = None
    idempotencyKey: str | None = None


class ToolRegister(BaseModel):
    definition: dict


class ToolProbe(BaseModel):
    toolId: str | None = None


class ToolSetEnabled(BaseModel):
    enabled: bool


class ToolTaskCreate(BaseModel):
    toolId: str
    operationId: str
    params: dict | None = None
    inputs: list | None = None
    idempotencyKey: str | None = None
    maxAttempts: int | None = None


class WorldPlan(BaseModel):
    text: str
    seed: int | None = None
    mode: str | None = None
    name: str | None = None


class WorldBlueprintBody(BaseModel):
    blueprint: dict | None = None
    blueprintId: str | None = None
    version: int | None = None


class WorldRepair(BaseModel):
    authorized: bool = False


class WorldRollback(BaseModel):
    version: int


class WorldAgentCollect(BaseModel):
    requirementId: str


class PerfRun(BaseModel):
    worldgen: bool = True
    legacyDryRun: bool = False
    preview: bool = True
    terrain: bool = True
    measuredFrames: int | None = None
    warmupFrames: int | None = None
    scaleTierIds: list[str] | None = None


class ExportWaiver(BaseModel):
    ruleId: str
    issueId: str | None = None
    reason: str


class ExportBuild(BaseModel):
    target: str = "web"
    commercial: bool = False
    waivers: list[ExportWaiver] | None = None


class ExportDisposition(BaseModel):
    commercial: bool = False
    waivers: list[ExportWaiver] | None = None


class ExportForgeax(BaseModel):
    commercial: bool = False
    runSdk: bool = True
    waivers: list[ExportWaiver] | None = None


class MpStart(BaseModel):
    tcpPort: int | None = None
    wsPort: int | None = None
    host: str | None = None
    maxPlayers: int | None = None
    hostPlayerName: str | None = None
    transports: list[str] | None = None
    anticheatCompetitive: bool | None = None
    anticheatViewRadius: float | None = None
    anticheatRules: dict | None = None


class MpKick(BaseModel):
    sessionId: str
    reason: str | None = None


class MpRole(BaseModel):
    sessionId: str
    role: str


class MpRevoke(BaseModel):
    sessionId: str


class PerfPreset(BaseModel):
    preset: str
    custom: dict | None = None


class ToolApproveSuggestion(BaseModel):
    index: int = 0


class ToolScriptRegister(BaseModel):
    name: str
    content: str
    sourceDetail: str | None = None
    dependencies: list[str] | None = None
    capabilities: list[str] | None = None
    permissions: list[str] | None = None


class ToolScriptAuthorize(BaseModel):
    scriptId: str
    version: int


class PluginBundleBody(BaseModel):
    bundle: dict


class PluginPermissionBody(BaseModel):
    permission: str


class PluginInvokeBody(BaseModel):
    command: str
    args: dict | None = None


# ---- routes ---------------------------------------------------------------

@app.get("/api/health")
def health():
    return {"ok": True, "service": "aether-backend"}


@app.get("/api/update-status")
def update_status():
    """Last startup update-check result (written by `aether update-check`).

    Read-only and unauthenticated like /api/health: it only exposes public
    version information. Missing or corrupt status file is not an error —
    the editor simply shows no update notice.
    """
    import json as _json

    p = DATA_DIR / "update-status.json"
    try:
        status = _json.loads(p.read_text())
        if not isinstance(status, dict):
            raise ValueError("status is not an object")
    except (OSError, ValueError):
        return {"available": False, "status": None}
    return {"available": bool(status.get("updateAvailable")), "status": status}


@app.get("/api/dev/session")
def dev_session():
    if not DEV_MODE:
        raise HTTPException(status_code=404, detail="not found")
    return {"token": TOKEN, "actor": "owner"}


# ---- M18 version management ------------------------------------------------
# Four version domains (engine/project/resource/SDK). Read paths are served
# from the version store files; write paths (snapshot/rollback) go through
# tools/version-op.mts so the TS VersionStore stays the single writer
# implementation, while live scene mutation always goes through the Core
# Host M0 pipeline (scene.restoreVersion).

ENGINE_VERSION = "2.2.0"
SDK_VERSION = "1.0.0"


def _parse_engine_version(v: str) -> tuple[int, int, int]:
    parts = v.split(".")
    if len(parts) != 3 or not all(p.isdigit() for p in parts):
        raise ValueError(f"malformed engine version: {v}")
    return int(parts[0]), int(parts[1]), int(parts[2])


def _next_feature_version(v: str = ENGINE_VERSION) -> str:
    major, feature, _patch = _parse_engine_version(v)
    return f"{major}.{feature + 1}.0"


def _next_patch_version(v: str = ENGINE_VERSION) -> str:
    major, feature, patch = _parse_engine_version(v)
    return f"{major}.{feature}.{patch + 1}"


# Owner version-numbering rule (2026-12-07), mirrored from
# @aether/versioning VERSION_NUMBERING_RULE: feature updates bump the
# second digit, small updates bump the third; same X.Y line compatible,
# older feature line migrates per-format, newer feature line refused.
VERSION_RULE = {
    "scheme": "X.Y.Z",
    "featureDigit": 2,
    "patchDigit": 3,
    "current": ENGINE_VERSION,
    "nextFeature": _next_feature_version(),
    "nextPatch": _next_patch_version(),
    "compatibility": {
        "sameFeatureLine": "COMPATIBLE",
        "olderFeatureLine": "MIGRATION_REQUIRED",
        "newerFeatureLine": "INCOMPATIBLE",
    },
    "rule": "Feature updates increment the second digit and zero the third; small updates increment the third digit. Patch differences within one X.Y line are compatible; older feature lines migrate per-format; newer feature lines are refused by older engines.",
}

VERSION_FORMATS = [
    {"formatId": "aether.scene", "domain": "resource", "currentVersion": 2, "minReadableVersion": 0},
    {"formatId": "aether.vn-story", "domain": "resource", "currentVersion": 1, "minReadableVersion": 1},
    {"formatId": "aether.script-graph", "domain": "resource", "currentVersion": 1, "minReadableVersion": 1},
    {"formatId": "aether.asset-versions", "domain": "resource", "currentVersion": 1, "minReadableVersion": 1},
    {"formatId": "aether.project-manifest", "domain": "project", "currentVersion": 1, "minReadableVersion": 1},
    {"formatId": "aether.version-store", "domain": "project", "currentVersion": 1, "minReadableVersion": 1},
    {"formatId": "aether.backend-db", "domain": "resource", "currentVersion": 2, "minReadableVersion": 1},
    {"formatId": "aether.backup", "domain": "project", "currentVersion": 1, "minReadableVersion": 1},
    {"formatId": "aether.backup-store", "domain": "project", "currentVersion": 1, "minReadableVersion": 1},
]


def _project_dir(project_id: str) -> Path:
    return DATA_DIR / "projects" / project_id


def _version_op(op: str, project_id: str, payload: dict | None = None, extra: list[str] | None = None) -> dict:
    """Run tools/version-op.mts (single TS writer for the version store)."""
    import json as _json
    import subprocess
    import tempfile

    cmd = resolve_host_command() + [
        str(REPO_ROOT / "tools" / "version-op.mts"), op,
        "--project-dir", str(_project_dir(project_id)),
        "--project-id", project_id,
    ]
    payload_file = None
    if payload is not None:
        fd, payload_file = tempfile.mkstemp(prefix="aether-version-payload-", suffix=".json")
        with os.fdopen(fd, "w") as f:
            _json.dump(payload, f)
        cmd += ["--payload", payload_file]
    if extra:
        cmd += extra
    try:
        proc = subprocess.run(cmd, cwd=str(REPO_ROOT), capture_output=True, text=True, timeout=120)
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=504, detail=f"version-op {op} timed out")
    finally:
        if payload_file:
            try:
                os.unlink(payload_file)
            except OSError:
                pass
    try:
        result = _json.loads(proc.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        raise HTTPException(status_code=502, detail=f"version-op {op} failed: {proc.stdout[-300:]} {proc.stderr[-300:]}")
    if not result.get("ok"):
        raise HTTPException(status_code=422, detail=result.get("error", f"version-op {op} failed"))
    return result


def _asset_records(project_id: str) -> list[dict]:
    """Published asset records across the project's scene dirs."""
    import json as _json

    records = []
    scenes_dir = _project_dir(project_id) / "scenes"
    if scenes_dir.exists():
        for scene_dir in sorted(scenes_dir.iterdir()):
            published = scene_dir / "assets" / "published"
            if not published.exists():
                continue
            for rec_file in sorted(published.glob("*.json")):
                try:
                    rec = _json.loads(rec_file.read_text())
                except (OSError, ValueError):
                    continue
                if isinstance(rec, dict) and rec.get("assetId") and rec.get("contentHash"):
                    records.append(rec)
    return records


def _scene_payloads(project_id: str, actor: str) -> list[dict]:
    scenes = db.list_scenes(project_id)
    payloads = []
    for scene in scenes:
        client = host_client(scene, actor)
        state = ipc_or_502(lambda: client.call("getState"))
        payloads.append({
            "sceneId": scene["id"],
            "data": state.get("state"),
            "revision": state.get("revision", 0),
        })
    return payloads


class SnapshotRequest(BaseModel):
    label: str = "snapshot"


class RollbackRequest(BaseModel):
    targetVersion: int


@app.get("/api/version-info")
def version_info(x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    authenticate(x_aether_token, x_aether_actor)
    return {
        "engine": ENGINE_VERSION,
        "sdk": SDK_VERSION,
        "versionRule": VERSION_RULE,
        "dbSchema": db.schema_info(),
        "formats": VERSION_FORMATS,
    }


@app.get("/api/projects/{project_id}/versions")
def list_versions(project_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    authenticate(x_aether_token, x_aether_actor)
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="project not found")
    return _version_op("list", project_id)


@app.get("/api/projects/{project_id}/versions/diff")
def diff_versions(project_id: str, fromVersion: int, toVersion: int, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    authenticate(x_aether_token, x_aether_actor)
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="project not found")
    return _version_op("diff", project_id, extra=["--from", str(fromVersion), "--to", str(toVersion)])


@app.get("/api/projects/{project_id}/versions/audit")
def version_audit(project_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    authenticate(x_aether_token, x_aether_actor)
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="project not found")
    return _version_op("audit", project_id)


@app.post("/api/projects/{project_id}/versions/snapshot")
def create_snapshot(project_id: str, body: SnapshotRequest, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="project not found")
    payload = {
        "label": body.label,
        "actor": actor,
        "projectName": project["name"],
        "scenes": _scene_payloads(project_id, actor),
        "assetRecords": _asset_records(project_id),
    }
    result = _version_op("snapshot", project_id, payload)
    db.audit(actor, None, "version.snapshot", {"projectId": project_id, "version": result["manifest"]["version"]})
    return result


@app.post("/api/projects/{project_id}/versions/rollback")
def rollback_version(project_id: str, body: RollbackRequest, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="project not found")
    asset_records = _asset_records(project_id)
    begin = _version_op("rollback-begin", project_id, {
        "targetVersion": body.targetVersion,
        "actor": actor,
        "projectName": project["name"],
        "currentScenes": _scene_payloads(project_id, actor),
        "assetRecords": asset_records,
    })
    plan = begin["plan"]
    if not plan["ok"]:
        return {"ok": False, "result": {
            "ok": False, "targetVersion": body.targetVersion,
            "preservedVersion": plan["preservedVersion"],
            "restoredScenes": [], "failedScenes": plan["failedScenes"],
            "message": "rollback aborted at preflight; current data preserved, nothing overwritten",
        }}
    restored: list[str] = []
    failed: list[dict] = []
    scenes_by_id = {s["id"]: s for s in db.list_scenes(project_id)}
    for target in plan["targets"]:
        scene = scenes_by_id[target["sceneId"]]
        client = host_client(scene, actor)
        state = ipc_or_502(lambda: client.call("getState"))
        command = {
            "commandId": f"m18-rollback-v{body.targetVersion}-{target['sceneId']}-{plan['preservedVersion']}",
            "actor": actor,
            "baseRevision": state.get("revision", 0),
            "type": "scene.restoreVersion",
            "params": {
                "scene": target["scene"],
                "sourceVersion": body.targetVersion,
                "expectedCurrentHash": target["expectedCurrentHash"],
            },
        }
        result = ipc_or_502(lambda: client.submit(command))
        if result.get("status") == "committed":
            restored.append(target["sceneId"])
        else:
            failed.append({"sceneId": target["sceneId"], "code": result.get("code", "ERROR"), "message": result.get("message", "")})
    finish = _version_op("rollback-finish", project_id, {
        "targetVersion": body.targetVersion,
        "actor": actor,
        "projectName": project["name"],
        "preservedVersion": plan["preservedVersion"],
        "restoredScenes": restored,
        "failedScenes": failed,
        "afterScenes": _scene_payloads(project_id, actor),
        "assetRecords": asset_records,
    })
    db.audit(actor, None, "version.rollback", {"projectId": project_id, "targetVersion": body.targetVersion, "ok": finish["result"]["ok"]})
    return finish


# ---- M28 disaster recovery -------------------------------------------------
# Project-level backups on M18 mechanisms (no second version authority):
# content-addressed blob store + per-file-hash manifests anchored to M18
# snapshots; restore swaps scene dirs under a journal with a pre-restore
# recovery point, permission tombstones (no resurrection), and explicit
# partial-failure reporting. All writes go through tools/backup-op.mts
# (single TS writer). Restore-class operations require scene.admin on
# every project scene (default-deny), checked against the live Core Host
# permission snapshot before anything is closed or moved.


def _backup_op(op: str, project_id: str, payload: dict | None = None, extra: list[str] | None = None) -> dict:
    """Run tools/backup-op.mts. Partial results (ok:false with a result
    payload) are returned, not raised; hard refusals raise 422."""
    import json as _json
    import subprocess
    import tempfile

    cmd = resolve_host_command() + [
        str(REPO_ROOT / "tools" / "backup-op.mts"), op,
        "--project-dir", str(_project_dir(project_id)),
        "--project-id", project_id,
    ]
    payload_file = None
    if payload is not None:
        fd, payload_file = tempfile.mkstemp(prefix="aether-backup-payload-", suffix=".json")
        with os.fdopen(fd, "w") as f:
            _json.dump(payload, f)
        cmd += ["--payload", payload_file]
    if extra:
        cmd += extra
    try:
        proc = subprocess.run(cmd, cwd=str(REPO_ROOT), capture_output=True, text=True, timeout=300)
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=504, detail=f"backup-op {op} timed out")
    finally:
        if payload_file:
            try:
                os.unlink(payload_file)
            except OSError:
                pass
    try:
        result = _json.loads(proc.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        raise HTTPException(status_code=502, detail=f"backup-op {op} failed: {proc.stdout[-300:]} {proc.stderr[-300:]}")
    if "result" in result or "verify" in result or "manifest" in result or "backups" in result or "journal" in result:
        return result
    if not result.get("ok"):
        raise HTTPException(status_code=422, detail=result.get("error", f"backup-op {op} failed"))
    return result


def _require_scene_admin(project_id: str, actor: str) -> None:
    """Default-deny gate for restore-class operations: the actor must
    hold scene.admin on every scene of the project (live host snapshot)."""
    for scene in db.list_scenes(project_id):
        client = host_client(scene, actor)
        status = ipc_or_502(lambda: client.call("status"))
        grants = (status.get("permissions") or {}).get("grants") or {}
        if "scene.admin" not in grants.get(actor, []):
            raise HTTPException(status_code=403, detail=f"actor {actor} lacks scene.admin on scene {scene['id']}")


def _require_scene_admin_on_scene(scene: dict, actor: str) -> None:
    """G14 hardening: permission mutation requires scene.admin on that
    scene (live host snapshot). The owner holds it by default; agent
    actors never do unless explicitly granted, so an actor token alone
    cannot self-grant."""
    client = host_client(scene, actor)
    status = ipc_or_502(lambda: client.call("status"))
    grants = (status.get("permissions") or {}).get("grants") or {}
    if "scene.admin" not in grants.get(actor, []):
        raise HTTPException(status_code=403, detail=f"actor {actor} lacks scene.admin on scene {scene['id']}")


def _close_project_scenes(project_id: str, actor: str) -> None:
    for scene in db.list_scenes(project_id):
        try:
            hosts.close_scene(scene["id"])
        except HostCloseError as e:
            db.audit(actor, scene["id"], "scene.close-failed", {"error": str(e)})
            raise HTTPException(status_code=500, detail=f"scene close failed: {e}")


def _project_or_404(project_id: str) -> dict:
    project = db.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="project not found")
    return project


class BackupCreateRequest(BaseModel):
    label: str = "backup"


class BackupRestoreNewRequest(BaseModel):
    name: str


class BackupPruneRequest(BaseModel):
    keepLast: int


@app.get("/api/projects/{project_id}/backups")
def list_backups(project_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    authenticate(x_aether_token, x_aether_actor)
    _project_or_404(project_id)
    return _backup_op("list", project_id)


@app.post("/api/projects/{project_id}/backups")
def create_backup(project_id: str, body: BackupCreateRequest, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    project = _project_or_404(project_id)
    # Anchor every scene at a fresh checkpoint through the Core Host
    # (sole writer), then copy+verify via backup-op.
    for scene in db.list_scenes(project_id):
        client = host_client(scene, actor)
        ipc_or_502(lambda: client.call("checkpoint"))
    result = _backup_op("create", project_id, {
        "actor": actor, "label": body.label,
        "projectName": project["name"], "mode": "checkpointed",
    })
    db.audit(actor, None, "backup.create", {"projectId": project_id, "backupId": result["manifest"]["backupId"]})
    return result


@app.post("/api/projects/{project_id}/backups/{backup_id}/verify")
def verify_backup(project_id: str, backup_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    _project_or_404(project_id)
    result = _backup_op("verify", project_id, {"actor": actor}, extra=["--backup", backup_id])
    db.audit(actor, None, "backup.verify", {"projectId": project_id, "backupId": backup_id, "ok": result.get("ok")})
    return result


@app.post("/api/projects/{project_id}/backups/{backup_id}/drill")
def drill_backup(project_id: str, backup_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    _project_or_404(project_id)
    result = _backup_op("drill", project_id, {"actor": actor}, extra=["--backup", backup_id])
    db.audit(actor, None, "backup.drill", {"projectId": project_id, "backupId": backup_id, "ok": result.get("ok")})
    return result


@app.post("/api/projects/{project_id}/backups/{backup_id}/restore")
def restore_backup(project_id: str, backup_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    project = _project_or_404(project_id)
    _require_scene_admin(project_id, actor)
    _close_project_scenes(project_id, actor)
    result = _backup_op("restore", project_id, {
        "backupId": backup_id, "actor": actor, "projectName": project["name"],
    })
    db.audit(actor, None, "backup.restore", {"projectId": project_id, "backupId": backup_id, "ok": result.get("ok")})
    return result


@app.post("/api/projects/{project_id}/backups/{backup_id}/restore-new")
def restore_backup_new_project(project_id: str, backup_id: str, body: BackupRestoreNewRequest, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    _project_or_404(project_id)
    _require_scene_admin(project_id, actor)
    listing = _backup_op("list", project_id)
    entry = next((b for b in listing.get("backups", []) if b.get("backupId") == backup_id), None)
    if not entry or not entry.get("manifest"):
        raise HTTPException(status_code=404, detail="backup not found or corrupt")
    scene_ids = [s["sceneId"] for s in entry["manifest"].get("scenes", [])]
    for scene_id in scene_ids:
        if db.get_scene(scene_id):
            raise HTTPException(status_code=409, detail=f"scene id {scene_id} already exists; restore-new requires free scene ids (use CLI restore-new to a directory for manual recovery)")
    new_project_id = uuid.uuid4().hex[:12]
    result = _backup_op("restore-new", project_id, {
        "backupId": backup_id, "actor": actor,
        "targetProjectDir": str(_project_dir(new_project_id)),
    })
    if not result.get("ok"):
        return result
    db.create_project(new_project_id, body.name)
    for scene_id in scene_ids:
        db.create_scene(scene_id, new_project_id, scene_id)
    db.audit(actor, None, "backup.restore-new", {"projectId": project_id, "backupId": backup_id, "newProjectId": new_project_id})
    return {"ok": True, "projectId": new_project_id, "result": result.get("result")}


@app.post("/api/projects/{project_id}/backups/prune")
def prune_backups(project_id: str, body: BackupPruneRequest, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    _project_or_404(project_id)
    _require_scene_admin(project_id, actor)
    result = _backup_op("prune", project_id, {"actor": actor, "keepLast": body.keepLast})
    db.audit(actor, None, "backup.prune", {"projectId": project_id, "keepLast": body.keepLast, "ok": result.get("ok")})
    return result


@app.post("/api/projects/{project_id}/backups/rollback-restore")
def rollback_restore(project_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    _project_or_404(project_id)
    _require_scene_admin(project_id, actor)
    _close_project_scenes(project_id, actor)
    result = _backup_op("rollback-restore", project_id, {"actor": actor})
    db.audit(actor, None, "backup.recover", {"projectId": project_id, "ok": result.get("ok")})
    return result


@app.post("/api/projects")
def create_project(body: CreateProject, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    project_id = uuid.uuid4().hex[:12]
    db.create_project(project_id, body.name)
    db.audit(actor, None, "project.create", {"projectId": project_id, "name": body.name})
    return {"id": project_id, "name": body.name}


@app.get("/api/projects")
def list_projects(x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    authenticate(x_aether_token, x_aether_actor)
    return {"projects": db.list_projects()}


@app.post("/api/projects/{project_id}/scenes")
def create_scene(project_id: str, body: CreateScene, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    if not db.get_project(project_id):
        raise HTTPException(status_code=404, detail="project not found")
    scene_id = uuid.uuid4().hex[:12]
    db.create_scene(scene_id, project_id, body.name, created_by=actor)
    db.audit(actor, scene_id, "scene.create", {"projectId": project_id, "name": body.name})
    return {"id": scene_id, "projectId": project_id, "name": body.name}


@app.get("/api/projects/{project_id}/scenes")
def list_scenes(project_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    authenticate(x_aether_token, x_aether_actor)
    return {"scenes": db.list_scenes(project_id)}


@app.post("/api/scenes/{scene_id}/open")
def open_scene(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    status = ipc_or_502(lambda: client.call("status"))
    # G14: a non-owner actor who created this scene receives scene.edit
    # and scene.admin in it (new scenes only; pre-existing scenes are
    # never auto-granted). The creator owns the brand-new scene, so
    # admin-grade operations on it (export, restore) are theirs to run;
    # the MCP layer still requires its own explicit admin grant before
    # an agent may invoke those tools. Grants are issued through an
    # owner-bound host session and land in the WAL permission record +
    # backend audit like any owner grant.
    if actor != "owner" and scene.get("created_by") == actor:
        grants = (status.get("permissions") or {}).get("grants") or {}
        missing = [c for c in ("scene.edit", "scene.admin") if c not in grants.get(actor, [])]
        if missing:
            owner_client = host_client(scene, "owner")
            for capability in missing:
                result = ipc_or_502(lambda capability=capability: owner_client.call("grant", {"actor": actor, "capability": capability}))
                db.set_projection(scene_id, actor, capability, True, int(result.get("epoch", 0)))
                db.audit(actor, scene_id, "permission.grant", {"target": actor, "capability": capability, "basis": "scene-creator", "epoch": result.get("epoch")})
            status = ipc_or_502(lambda: client.call("status"))
    db.rebuild_projection(scene_id, status.get("permissions", {}))
    db.audit(actor, scene_id, "scene.open", {"revision": status.get("revision")})
    return status


@app.post("/api/scenes/{scene_id}/close")
def close_scene(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene_or_404(scene_id)
    try:
        closed = hosts.close_scene(scene_id)
    except HostCloseError as e:
        # WIN-FIX-4: exit unconfirmed is an explicit error, never a
        # fake {"closed": true}.
        db.audit(actor, scene_id, "scene.close-failed", {"error": str(e)})
        raise HTTPException(status_code=500, detail=f"scene close failed: {e}")
    db.audit(actor, scene_id, "scene.close", {"closed": closed})
    return {"closed": closed}


@app.get("/api/scenes/{scene_id}/status")
def scene_status(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("status"))


@app.post("/api/scenes/{scene_id}/commands")
def submit_command(scene_id: str, body: SubmitCommand, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.submit(body.command))
    db.audit(actor, scene_id, "command.submit", {"commandId": body.command.get("commandId"), "type": body.command.get("type"), "result": result.get("status")})
    return result


@app.post("/api/scenes/{scene_id}/transactions")
def submit_transaction(scene_id: str, body: SubmitTransaction, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("submitTransaction", {"transaction": body.transaction}))
    db.audit(actor, scene_id, "transaction.submit", {"transactionId": body.transaction.get("transactionId"), "result": result.get("status")})
    return result


@app.post("/api/scenes/{scene_id}/undo")
def undo(scene_id: str, body: UndoRequest, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    params = {k: v for k, v in body.model_dump().items() if v not in (None, False)}
    result = ipc_or_502(lambda: client.call("undo", params))
    db.audit(actor, scene_id, "command.undo", {"result": result.get("status"), "force": body.force})
    return result


@app.post("/api/scenes/{scene_id}/redo")
def redo(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("redo"))
    db.audit(actor, scene_id, "command.redo", {"result": result.get("status")})
    return result


@app.get("/api/scenes/{scene_id}/state")
def scene_state(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("getState"))


@app.get("/api/scenes/{scene_id}/history")
def scene_history(scene_id: str, limit: int = 200, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("historyTimeline", {"limit": limit}))


@app.get("/api/scenes/{scene_id}/changes")
def scene_changes(scene_id: str, since: int = 0, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("getChanges", {"since": since}))


@app.post("/api/scenes/{scene_id}/permissions/grant")
def grant_permission(scene_id: str, body: PermissionRequest, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    _require_scene_admin_on_scene(scene, actor)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("grant", {"actor": body.actor, "capability": body.capability}))
    db.set_projection(scene_id, body.actor, body.capability, True, int(result.get("epoch", 0)))
    db.audit(actor, scene_id, "permission.grant", {"target": body.actor, "capability": body.capability, "epoch": result.get("epoch")})
    return result


@app.post("/api/scenes/{scene_id}/permissions/revoke")
def revoke_permission(scene_id: str, body: PermissionRequest, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    _require_scene_admin_on_scene(scene, actor)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("revoke", {"actor": body.actor, "capability": body.capability}))
    db.set_projection(scene_id, body.actor, body.capability, False, int(result.get("epoch", 0)))
    db.audit(actor, scene_id, "permission.revoke", {"target": body.actor, "capability": body.capability, "epoch": result.get("epoch")})
    return result


@app.get("/api/scenes/{scene_id}/permissions")
def list_permissions(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    authenticate(x_aether_token, x_aether_actor)
    scene_or_404(scene_id)
    return {"permissions": db.list_projection(scene_id)}


@app.post("/api/scenes/{scene_id}/assets")
def upload_asset(scene_id: str, body: AssetUpload, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    staged = ipc_or_502(lambda: client.call("stageAsset", {"base64": body.base64, "name": body.name}))
    published = ipc_or_502(lambda: client.call("publishAsset", {"assetId": staged.get("assetId")}))
    db.audit(actor, scene_id, "asset.publish", {"assetId": published.get("assetId"), "name": body.name})
    return published


@app.post("/api/scenes/{scene_id}/assets/import")
def import_asset(scene_id: str, body: AssetUpload, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("importAsset", {"base64": body.base64, "name": body.name}))
    db.audit(actor, scene_id, "asset.import", {"name": body.name, "ok": result.get("ok"), "format": result.get("format")})
    return result


@app.get("/api/scenes/{scene_id}/assets")
def list_assets(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("listAssets"))


@app.get("/api/scenes/{scene_id}/assets/{asset_id}/bytes")
def asset_bytes(scene_id: str, asset_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("assetBytes", {"assetId": asset_id}))


@app.get("/api/scenes/{scene_id}/assets/{asset_id}/thumbnail")
def asset_thumbnail(scene_id: str, asset_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("assetThumbnail", {"assetId": asset_id}))


@app.get("/api/scenes/{scene_id}/library")
def library_list(scene_id: str, menu: str | None = None, text: str | None = None, kind: str | None = None,
                 sourceKind: str | None = None, sourceDetail: str | None = None, category: str | None = None,
                 tag: str | None = None, licenseId: str | None = None,
                 x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    query = {k: v for k, v in {"menu": menu, "text": text, "kind": kind, "sourceKind": sourceKind,
             "sourceDetail": sourceDetail, "category": category, "tag": tag, "licenseId": licenseId}.items() if v is not None}
    return ipc_or_502(lambda: client.call("libraryList", {"query": query}))


@app.post("/api/scenes/{scene_id}/library/import")
def library_import(scene_id: str, body: LibraryImport, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("libraryImport", body.model_dump(exclude_none=True)))
    db.audit(actor, scene_id, "library.import", {"name": body.name, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/library/{asset_id}/license")
def library_set_license(scene_id: str, asset_id: str, body: LibrarySetLicense, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("librarySetLicense", {"assetId": asset_id, "license": body.license, "note": body.note}))
    db.audit(actor, scene_id, "library.setLicense", {"assetId": asset_id, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/library/recover-staging")
def library_recover(scene_id: str, body: LibraryRecover, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("libraryRecoverStaging", {"action": body.action}))


@app.post("/api/scenes/{scene_id}/library/search-remote")
def library_search_remote(scene_id: str, body: LibrarySearchRemote, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("librarySearchRemote", {"provider": body.provider, "query": body.query}))


@app.post("/api/scenes/{scene_id}/library/download")
def library_download(scene_id: str, body: LibraryDownload, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("libraryDownload", body.model_dump()))
    db.audit(actor, scene_id, "library.download", {"provider": body.provider, "ok": result.get("ok")})
    return result


@app.get("/api/scenes/{scene_id}/library/duplicates")
def library_duplicates(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("libraryDuplicates", {}))


@app.post("/api/scenes/{scene_id}/library/duplicates/impact")
def library_duplicates_impact(scene_id: str, body: dict, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("libraryDuplicates", {"keepAssetId": body.get("keepAssetId"), "groupAssetIds": body.get("groupAssetIds")}))


@app.get("/api/scenes/{scene_id}/library/references")
def library_references(scene_id: str, asset_id: str | None = None, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    params = {"assetId": asset_id} if asset_id else {}
    return ipc_or_502(lambda: client.call("libraryReferences", params))


@app.post("/api/scenes/{scene_id}/library/export-check")
def library_export_check(scene_id: str, body: LibraryExportCheck, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("libraryExportCheck", {"commercial": body.commercial}))


@app.get("/api/scenes/{scene_id}/generation/providers")
def generation_providers(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("generationProviders", {}))


@app.get("/api/scenes/{scene_id}/generation/tasks")
def generation_tasks(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("generationList", {}))


@app.post("/api/scenes/{scene_id}/generation/tasks")
def generation_create(scene_id: str, body: GenerationCreate, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("generationCreate", body.model_dump(exclude_none=True)))
    db.audit(actor, scene_id, "generation.create", {"provider": body.providerId, "kind": body.kind, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/generation/tasks/{task_id}/cancel")
def generation_cancel(scene_id: str, task_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("generationCancel", {"taskId": task_id}))
    db.audit(actor, scene_id, "generation.cancel", {"taskId": task_id, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/generation/tasks/{task_id}/retry")
def generation_retry(scene_id: str, task_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("generationRetry", {"taskId": task_id}))
    db.audit(actor, scene_id, "generation.retry", {"taskId": task_id, "ok": result.get("ok")})
    return result


@app.get("/api/scenes/{scene_id}/modeling/generators")
def modeling_generators(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("modelingGenerators", {}))


@app.get("/api/scenes/{scene_id}/modeling/quality/{asset_id}")
def modeling_quality(scene_id: str, asset_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("modelingQuality", {"assetId": asset_id}))


@app.get("/api/scenes/{scene_id}/modeling/lod/{asset_id}")
def modeling_lod(scene_id: str, asset_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("modelingLod", {"assetId": asset_id}))


# ---- M5 AI world building ---------------------------------------------------


@app.post("/api/scenes/{scene_id}/world/plan")
def world_plan(scene_id: str, body: WorldPlan, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("worldPlan", body.model_dump(exclude_none=True)))


@app.post("/api/scenes/{scene_id}/world/validate")
def world_validate(scene_id: str, body: WorldBlueprintBody, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("worldValidate", body.model_dump(exclude_none=True), timeout=60.0))


@app.get("/api/scenes/{scene_id}/world/presets")
def world_presets(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("worldPresets", {}))


@app.post("/api/scenes/{scene_id}/world/preset")
def world_preset(scene_id: str, body: dict, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("worldPreset", body, timeout=120.0))


@app.post("/api/scenes/{scene_id}/world/variant")
def world_variant(scene_id: str, body: dict, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("worldVariant", body, timeout=120.0))


@app.get("/api/scenes/{scene_id}/world/demo")
def world_demo(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("worldDemo", {}))


@app.post("/api/scenes/{scene_id}/world/generate")
def world_generate(scene_id: str, body: WorldBlueprintBody, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("worldGenerate", body.model_dump(exclude_none=True), timeout=300.0))
    report = result.get("report") or {}
    db.audit(actor, scene_id, "world.generate", {"blueprintId": report.get("blueprintId"), "blueprintHash": report.get("blueprintHash"), "ok": result.get("ok")})
    return result


@app.get("/api/scenes/{scene_id}/world/quality")
def world_quality(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("worldQuality", {}, timeout=120.0))


@app.post("/api/scenes/{scene_id}/world/repair")
def world_repair(scene_id: str, body: WorldRepair, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("worldRepair", body.model_dump(exclude_none=True), timeout=300.0))
    db.audit(actor, scene_id, "world.repair", {"authorized": body.authorized, "fixed": result.get("fixedCount"), "ok": result.get("ok")})
    return result


@app.get("/api/scenes/{scene_id}/world/blueprints")
def world_blueprints(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("worldBlueprintList", {}))


@app.post("/api/scenes/{scene_id}/world/blueprints")
def world_blueprint_save(scene_id: str, body: WorldBlueprintBody, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("worldBlueprintSave", body.model_dump(exclude_none=True)))
    saved = result.get("saved") or {}
    db.audit(actor, scene_id, "world.blueprint-save", {"blueprintId": saved.get("blueprintId"), "version": saved.get("version"), "ok": result.get("ok")})
    return result


@app.get("/api/scenes/{scene_id}/world/blueprints/{blueprint_id}")
def world_blueprint_get(scene_id: str, blueprint_id: str, version: int | None = None, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    params = {"blueprintId": blueprint_id}
    if version is not None:
        params["version"] = version
    return ipc_or_502(lambda: client.call("worldBlueprintGet", params))


@app.post("/api/scenes/{scene_id}/world/blueprints/{blueprint_id}/rollback")
def world_blueprint_rollback(scene_id: str, blueprint_id: str, body: WorldRollback, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("worldBlueprintRollback", {"blueprintId": blueprint_id, "version": body.version}))
    db.audit(actor, scene_id, "world.blueprint-rollback", {"blueprintId": blueprint_id, "version": body.version, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/world/agent/requirement")
def world_agent_requirement(scene_id: str, body: WorldPlan, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("worldAgentRequirement", body.model_dump(exclude_none=True)))
    manifest = result.get("manifest") or {}
    db.audit(actor, scene_id, "world.agent-requirement", {"requirementId": manifest.get("requirementId"), "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/world/agent/collect")
def world_agent_collect(scene_id: str, body: WorldAgentCollect, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("worldAgentCollect", body.model_dump(exclude_none=True)))


# ---- M26 Perf Lab ------------------------------------------------------------


@app.get("/api/scenes/{scene_id}/perf/presets")
def perf_presets(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("perfPresets", {}))


@app.post("/api/scenes/{scene_id}/perf/preset")
def perf_preset_set(scene_id: str, body: PerfPreset, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("perfSetPreset", body.model_dump(exclude_none=True)))
    db.audit(actor, scene_id, "perf.set-preset", {"preset": body.preset, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/perf/run")
def perf_run(scene_id: str, body: PerfRun, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("perfRun", body.model_dump(exclude_none=True), timeout=960.0))
    report = result.get("report") or {}
    env = report.get("environment") or {}
    db.audit(actor, scene_id, "perf.run", {"reportHash": report.get("reportHash"), "evidenceClass": env.get("evidenceClass"), "ok": result.get("ok")})
    return result


@app.get("/api/scenes/{scene_id}/perf/report")
def perf_report(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("perfReport", {}))



# ---- M8 Build & Export -------------------------------------------------------


@app.post("/api/scenes/{scene_id}/export/disposition")
def export_disposition(scene_id: str, body: ExportDisposition, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("exportDisposition", body.model_dump(exclude_none=True), timeout=300.0))
    db.audit(actor, scene_id, "export.disposition", {"verdict": (result.get("disposition") or {}).get("verdict"), "waivers": len(body.waivers or [])})
    return result


@app.post("/api/scenes/{scene_id}/export/build")
def export_build(scene_id: str, body: ExportBuild, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("exportBuild", body.model_dump(exclude_none=True), timeout=600.0))
    db.audit(actor, scene_id, "export.build", {"buildId": result.get("buildId"), "ok": result.get("ok"), "target": body.target, "waivers": len(body.waivers or [])})
    return result


@app.get("/api/scenes/{scene_id}/export/states")
def export_states(scene_id: str, buildId: str = "", x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("exportStates", {"buildId": buildId}))


@app.post("/api/scenes/{scene_id}/export/forgeax")
def export_forgeax(scene_id: str, body: ExportForgeax, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("exportConvertForgeax", body.model_dump(exclude_none=True), timeout=1500.0))
    db.audit(actor, scene_id, "export.forgeax", {"ok": result.get("ok")})
    return result


# ---- M34 multiplayer --------------------------------------------------------


@app.post("/api/scenes/{scene_id}/multiplayer/start")
def mp_start(scene_id: str, body: MpStart, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("mpStart", body.model_dump(exclude_none=True), timeout=30.0))
    db.audit(actor, scene_id, "multiplayer.start", {"addresses": (result.get("status") or {}).get("addresses")})
    return result


@app.post("/api/scenes/{scene_id}/multiplayer/stop")
def mp_stop(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("mpStop", {}, timeout=30.0))
    db.audit(actor, scene_id, "multiplayer.stop", {})
    return result


@app.get("/api/scenes/{scene_id}/multiplayer/status")
def mp_status(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("mpStatus", {}))


@app.post("/api/scenes/{scene_id}/multiplayer/kick")
def mp_kick(scene_id: str, body: MpKick, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("mpKick", body.model_dump(exclude_none=True)))
    db.audit(actor, scene_id, "multiplayer.kick", {"sessionId": body.sessionId, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/multiplayer/role")
def mp_role(scene_id: str, body: MpRole, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("mpSetRole", body.model_dump(exclude_none=True)))
    db.audit(actor, scene_id, "multiplayer.role", {"sessionId": body.sessionId, "role": body.role, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/multiplayer/revoke")
def mp_revoke(scene_id: str, body: MpRevoke, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("mpRevoke", body.model_dump(exclude_none=True)))
    db.audit(actor, scene_id, "multiplayer.revoke", {"sessionId": body.sessionId, "ok": result.get("ok")})
    return result


@app.get("/api/scenes/{scene_id}/multiplayer/anticheat")
def mp_anticheat(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("mpAnticheat", {}))


@app.get("/api/scenes/{scene_id}/multiplayer/anticheat/evidence")
def mp_anticheat_evidence(scene_id: str, limit: int = 100, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("mpAnticheatEvidence", {"limit": limit}))


class MpAnticheatPlayer(BaseModel):
    playerId: str
    note: str | None = None


@app.post("/api/scenes/{scene_id}/multiplayer/anticheat/export")
def mp_anticheat_export(scene_id: str, body: MpAnticheatPlayer, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("mpAnticheatExport", {"playerId": body.playerId}))


@app.post("/api/scenes/{scene_id}/multiplayer/anticheat/confirm-ban")
def mp_anticheat_confirm_ban(scene_id: str, body: MpAnticheatPlayer, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("mpAnticheatConfirmBan", {"playerId": body.playerId}))
    db.audit(actor, scene_id, "anticheat.ban-confirmed", {"playerId": body.playerId})
    return result


@app.post("/api/scenes/{scene_id}/multiplayer/anticheat/overturn")
def mp_anticheat_overturn(scene_id: str, body: MpAnticheatPlayer, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("mpAnticheatOverturn", {"playerId": body.playerId, "note": body.note or "appeal reviewed"}))
    db.audit(actor, scene_id, "anticheat.overturned", {"playerId": body.playerId})
    return result


@app.get("/api/scenes/{scene_id}/multiplayer/log")
def mp_log(scene_id: str, limit: int = 100, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("mpLog", {"limit": limit}))


# ---- M38 external tools -----------------------------------------------------


@app.get("/api/scenes/{scene_id}/external-tools")
def external_tools_list(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("toolsList", {}))


@app.post("/api/scenes/{scene_id}/external-tools/discover")
def external_tools_discover(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("toolsDiscover", {}))
    db.audit(actor, scene_id, "external-tools.discover", {"discovered": result.get("discovered"), "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/external-tools/register")
def external_tools_register(scene_id: str, body: ToolRegister, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("toolsRegister", {"definition": body.definition}))
    db.audit(actor, scene_id, "external-tools.register", {"toolId": (body.definition or {}).get("id"), "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/external-tools/probe")
def external_tools_probe(scene_id: str, body: ToolProbe, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("toolsProbe", body.model_dump(exclude_none=True)))
    db.audit(actor, scene_id, "external-tools.probe", {"toolId": body.toolId, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/external-tools/{tool_id}/enabled")
def external_tools_set_enabled(scene_id: str, tool_id: str, body: ToolSetEnabled, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("toolsSetEnabled", {"toolId": tool_id, "enabled": body.enabled}))
    db.audit(actor, scene_id, "external-tools.set-enabled", {"toolId": tool_id, "enabled": body.enabled, "ok": result.get("ok")})
    return result


@app.get("/api/scenes/{scene_id}/external-tools/tasks")
def external_tool_tasks(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("toolTasksList", {}))


@app.post("/api/scenes/{scene_id}/external-tools/tasks")
def external_tool_task_create(scene_id: str, body: ToolTaskCreate, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("toolTaskCreate", body.model_dump(exclude_none=True)))
    db.audit(actor, scene_id, "external-tools.task-create", {"toolId": body.toolId, "operationId": body.operationId, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/external-tools/tasks/{task_id}/cancel")
def external_tool_task_cancel(scene_id: str, task_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("toolTaskCancel", {"taskId": task_id}))
    db.audit(actor, scene_id, "external-tools.task-cancel", {"taskId": task_id, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/external-tools/tasks/{task_id}/retry")
def external_tool_task_retry(scene_id: str, task_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("toolTaskRetry", {"taskId": task_id}))
    db.audit(actor, scene_id, "external-tools.task-retry", {"taskId": task_id, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/external-tools/tasks/{task_id}/approve-suggestion")
def external_tool_approve_suggestion(scene_id: str, task_id: str, body: ToolApproveSuggestion, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("toolTaskApproveSuggestion", {"taskId": task_id, "index": body.index}))
    db.audit(actor, scene_id, "external-tools.approve-suggestion", {"taskId": task_id, "ok": result.get("ok")})
    return result


@app.get("/api/scenes/{scene_id}/external-tools/scripts")
def external_tool_scripts(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("toolScriptsList", {}))


@app.post("/api/scenes/{scene_id}/external-tools/scripts/register")
def external_tool_script_register(scene_id: str, body: ToolScriptRegister, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("toolScriptRegister", body.model_dump(exclude_none=True)))
    db.audit(actor, scene_id, "external-tools.script-register", {"name": body.name, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/external-tools/scripts/authorize")
def external_tool_script_authorize(scene_id: str, body: ToolScriptAuthorize, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("toolScriptAuthorize", body.model_dump(exclude_none=True)))
    db.audit(actor, scene_id, "external-tools.script-authorize", {"scriptId": body.scriptId, "version": body.version, "ok": result.get("ok")})
    return result


# ---- M27 plugins --------------------------------------------------------------
# Host-side capability gating is authoritative (management = scene.admin,
# invoke/read = scene.edit); the backend forwards the authenticated actor.


@app.get("/api/scenes/{scene_id}/plugins")
def plugins_list(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("pluginsList", {}))


@app.get("/api/scenes/{scene_id}/plugins/audit")
def plugins_audit(scene_id: str, limit: int = 100, plugin_id: str | None = None, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    params: dict = {"limit": limit}
    if plugin_id:
        params["pluginId"] = plugin_id
    return ipc_or_502(lambda: client.call("pluginsAudit", params))


@app.get("/api/scenes/{scene_id}/plugins/script-nodes")
def plugins_script_nodes(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    return ipc_or_502(lambda: client.call("pluginsScriptNodeDefs", {}))


@app.get("/api/scenes/{scene_id}/plugins/samples")
def plugins_samples(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    """Bundles for the in-repo sample plugins (local development aids)."""
    import base64
    import json as _json

    authenticate(x_aether_token, x_aether_actor)
    scene_or_404(scene_id)
    samples_dir = Path(__file__).resolve().parents[3] / "packages" / "plugin-host" / "samples"
    samples = []
    if samples_dir.is_dir():
        for entry in sorted(samples_dir.iterdir()):
            manifest_path = entry / "manifest.json"
            if not entry.is_dir() or not manifest_path.is_file():
                continue
            files = {}
            for f in sorted(entry.rglob("*")):
                if f.is_file():
                    files[str(f.relative_to(entry))] = base64.b64encode(f.read_bytes()).decode("ascii")
            samples.append({"dir": entry.name, "manifest": _json.loads(manifest_path.read_text(encoding="utf-8")), "files": files})
    return {"samples": samples}


@app.post("/api/scenes/{scene_id}/plugins/install")
def plugins_install(scene_id: str, body: PluginBundleBody, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("pluginsInstall", {"bundle": body.bundle}))
    db.audit(actor, scene_id, "plugins.install", {"pluginId": ((body.bundle or {}).get("manifest") or {}).get("id"), "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/plugins/upgrade")
def plugins_upgrade(scene_id: str, body: PluginBundleBody, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("pluginsUpgrade", {"bundle": body.bundle}))
    db.audit(actor, scene_id, "plugins.upgrade", {"pluginId": ((body.bundle or {}).get("manifest") or {}).get("id"), "ok": result.get("ok")})
    return result


@app.get("/api/scenes/{scene_id}/plugins/{plugin_id}")
def plugins_status(scene_id: str, plugin_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    status = ipc_or_502(lambda: client.call("pluginsStatus", {"pluginId": plugin_id}))
    manifest = ipc_or_502(lambda: client.call("pluginsManifest", {"pluginId": plugin_id}))
    return {"status": status.get("status"), "manifest": manifest.get("manifest"), "ok": status.get("ok") and manifest.get("ok")}


@app.post("/api/scenes/{scene_id}/plugins/{plugin_id}/activate")
def plugins_activate(scene_id: str, plugin_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("pluginsActivate", {"pluginId": plugin_id}))
    db.audit(actor, scene_id, "plugins.activate", {"pluginId": plugin_id, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/plugins/{plugin_id}/deactivate")
def plugins_deactivate(scene_id: str, plugin_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("pluginsDeactivate", {"pluginId": plugin_id}))
    db.audit(actor, scene_id, "plugins.deactivate", {"pluginId": plugin_id, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/plugins/{plugin_id}/unload")
def plugins_unload(scene_id: str, plugin_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("pluginsUnload", {"pluginId": plugin_id}))
    db.audit(actor, scene_id, "plugins.unload", {"pluginId": plugin_id, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/plugins/{plugin_id}/rollback")
def plugins_rollback(scene_id: str, plugin_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("pluginsRollback", {"pluginId": plugin_id}))
    db.audit(actor, scene_id, "plugins.rollback", {"pluginId": plugin_id, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/plugins/{plugin_id}/uninstall")
def plugins_uninstall(scene_id: str, plugin_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("pluginsUninstall", {"pluginId": plugin_id}))
    db.audit(actor, scene_id, "plugins.uninstall", {"pluginId": plugin_id, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/plugins/{plugin_id}/grant")
def plugins_grant(scene_id: str, plugin_id: str, body: PluginPermissionBody, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    _require_scene_admin_on_scene(scene, actor)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("pluginsGrant", {"pluginId": plugin_id, "permission": body.permission}))
    db.audit(actor, scene_id, "plugins.grant", {"pluginId": plugin_id, "permission": body.permission, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/plugins/{plugin_id}/revoke")
def plugins_revoke(scene_id: str, plugin_id: str, body: PluginPermissionBody, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    _require_scene_admin_on_scene(scene, actor)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("pluginsRevoke", {"pluginId": plugin_id, "permission": body.permission}))
    db.audit(actor, scene_id, "plugins.revoke", {"pluginId": plugin_id, "permission": body.permission, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/plugins/{plugin_id}/invoke")
def plugins_invoke(scene_id: str, plugin_id: str, body: PluginInvokeBody, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("pluginsInvoke", {"pluginId": plugin_id, "command": body.command, "args": body.args or {}}))
    db.audit(actor, scene_id, "plugins.invoke", {"pluginId": plugin_id, "command": body.command, "ok": result.get("ok")})
    return result


@app.post("/api/scenes/{scene_id}/checkpoint")
def checkpoint(scene_id: str, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    actor = authenticate(x_aether_token, x_aether_actor)
    scene = scene_or_404(scene_id)
    client = host_client(scene, actor)
    result = ipc_or_502(lambda: client.call("checkpoint"))
    db.audit(actor, scene_id, "scene.checkpoint", result)
    return result


@app.get("/api/audit")
def list_audit(scene_id: str | None = None, limit: int = 100, x_aether_token: str | None = Header(None), x_aether_actor: str | None = Header(None)):
    authenticate(x_aether_token, x_aether_actor)
    return {"events": db.list_audit(scene_id, limit)}


