"""Unified OpenClipo AI Media Kit Python Sidecar Entrypoint.

Runs Gemini (:8775/:9775), Flow (:8776/:9776), and Voice Colab (:8777) concurrently inside
a single asyncio process, packaged via PyInstaller as Tauri v2's `ai-media-kit` sidecar.
"""
from __future__ import annotations

import argparse
import asyncio
import logging
import multiprocessing
import os
import sys
from pathlib import Path


def _is_pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if sys.platform == "win32":
        import ctypes
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        STILL_ACTIVE = 259
        handle = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not handle:
            return False
        try:
            exit_code = ctypes.c_ulong()
            if ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
                return exit_code.value == STILL_ACTIVE
            return True
        finally:
            ctypes.windll.kernel32.CloseHandle(handle)
    else:
        try:
            os.kill(pid, 0)
            return True
        except ProcessLookupError:
            return False
        except PermissionError:
            return True


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="ai-media-kit", description="OpenClipo Unified AI Media Kit Sidecar")
    p.add_argument("--version", action="store_true", help="Print version and exit")
    p.add_argument("--host", default=os.environ.get("OPENCLIPO_KIT_HOST", "127.0.0.1"))
    p.add_argument("--data-dir", default=os.environ.get("OPENCLIPO_DATA_DIR", ""), help="Writable runtime data directory")
    p.add_argument("--gemini-port", type=int, default=int(os.environ.get("GEMINI_PORT", "8775")))
    p.add_argument("--gemini-ws-port", type=int, default=int(os.environ.get("EX_GEMINI_PORT", "9775")))
    p.add_argument("--flow-port", type=int, default=int(os.environ.get("FLOW_PORT", "8776")))
    p.add_argument("--flow-ws-port", type=int, default=int(os.environ.get("EX_FLOW_PORT", "9776")))
    p.add_argument("--voice-port", type=int, default=int(os.environ.get("VOICE_COLAB_PORT", "8777")))
    p.add_argument(
        "--services",
        default=os.environ.get("OPENCLIPO_KIT_SERVICES", "gemini,flow,voice"),
        help="Comma-separated subset of services to start: gemini,flow,voice",
    )
    p.add_argument("--parent-pid", type=int, default=0, help="Automatically shut down if parent PID exits")
    return p


def configure_env_from_args(args: argparse.Namespace) -> Path:
    if args.data_dir:
        os.environ["OPENCLIPO_DATA_DIR"] = str(Path(args.data_dir).expanduser().resolve())

    from ai_media_kit.paths import default_user_data_dir

    data_root = default_user_data_dir()
    os.environ["OPENCLIPO_DATA_DIR"] = str(data_root)

    os.environ.setdefault("GEMINI_KIT_DIR", str(data_root / "gemini"))
    os.environ["GEMINI_PORT"] = str(args.gemini_port)
    os.environ["EX_GEMINI_PORT"] = str(args.gemini_ws_port)

    os.environ.setdefault("FLOW_DATA_DIR", str(data_root / "flow"))
    os.environ["FLOW_PORT"] = str(args.flow_port)
    os.environ["EX_FLOW_PORT"] = str(args.flow_ws_port)

    os.environ.setdefault("VOICE_COLAB_DIR", str(data_root / "voice-colab"))
    os.environ["VOICE_COLAB_PORT"] = str(args.voice_port)

    for sub in ("gemini", "flow", "voice-colab"):
        (data_root / sub).mkdir(parents=True, exist_ok=True)
    return data_root


async def run_supervisor(args: argparse.Namespace) -> int:
    import uvicorn

    configure_env_from_args(args)
    wanted = {s.strip().lower() for s in args.services.split(",") if s.strip()}

    servers: list[tuple[str, uvicorn.Server]] = []

    if "gemini" in wanted:
        from ai_media_kit.gemini.main import app as gemini_app

        servers.append(
            (
                "gemini",
                uvicorn.Server(
                    uvicorn.Config(app=gemini_app, host=args.host, port=args.gemini_port, log_level="info")
                ),
            )
        )

    if "flow" in wanted:
        from ai_media_kit.flow.main import app as flow_app

        servers.append(
            (
                "flow",
                uvicorn.Server(
                    uvicorn.Config(app=flow_app, host=args.host, port=args.flow_port, log_level="info")
                ),
            )
        )

    if "voice" in wanted:
        from ai_media_kit.voice_colab.main import app as voice_app

        servers.append(
            (
                "voice",
                uvicorn.Server(
                    uvicorn.Config(app=voice_app, host=args.host, port=args.voice_port, log_level="info")
                ),
            )
        )

    if not servers:
        logging.warning("No services selected via --services")
        return 0

    async def _watchdog() -> None:
        if args.parent_pid <= 0:
            return
        while True:
            await asyncio.sleep(3.0)
            if not _is_pid_alive(args.parent_pid):
                logging.info("Parent PID %d exited; shutting down ai-media-kit sidecar", args.parent_pid)
                for _, srv in servers:
                    srv.should_exit = True
                return

    tasks = [asyncio.create_task(srv.serve(), name=f"serve-{name}") for name, srv in servers]
    if args.parent_pid > 0:
        tasks.append(asyncio.create_task(_watchdog(), name="parent-watchdog"))

    done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    for _, srv in servers:
        srv.should_exit = True
    for t in pending:
        t.cancel()
    await asyncio.gather(*pending, return_exceptions=True)
    for d in done:
        if d.exception() is not None:
            logging.error("Service task failed: %s", d.exception())
            return 1
    return 0


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    args = build_parser().parse_args(argv)
    if args.version:
        from ai_media_kit import __version__

        print(f"ai-media-kit {__version__}")
        return 0
    return asyncio.run(run_supervisor(args))


if __name__ == "__main__":
    multiprocessing.freeze_support()
    sys.exit(main())
