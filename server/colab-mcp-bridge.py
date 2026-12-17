#!/usr/bin/env python3
"""
Google Flow Studio — Enhanced Colab MCP Bridge.

Wraps the official `googlecolab/colab-mcp` (Apache 2.0) session proxy so that
`open_colab_browser_connection` accepts an optional `notebook_url` and defaults
to Google Flow Studio's L4-preconfigured `colab/google_flow_worker.ipynb`
instead of Colab's blank CPU `/notebooks/empty.ipynb`.
"""

import asyncio
import os
import sys
from urllib.parse import urlparse, urlunparse
import webbrowser

from fastmcp.dependencies import CurrentContext
from fastmcp.server.context import Context
from fastmcp.server.middleware.tool_injection import ToolInjectionMiddleware
from fastmcp.tools.tool import Tool

import colab_mcp
from colab_mcp import session as colab_session
from colab_mcp.websocket_server import COLAB, COLAB_ALT_DOMAIN

DEFAULT_NOTEBOOK_URL = (
    os.environ.get("GOOGLE_FLOW_COLAB_NOTEBOOK_URL", "").strip()
    or "https://colab.research.google.com/github/LanceHE6/agy-google-flow/blob/feat/v1.2.0-remote-gpu-worker/colab/google_flow_worker.ipynb"
)

ALLOWED_COLAB_HOSTS = frozenset(
    {
        urlparse(COLAB).hostname,
        urlparse(COLAB_ALT_DOMAIN).hostname,
    }
)


def resolve_colab_notebook_url(notebook_url: str = "") -> str:
    """Validate and normalize a Colab notebook URL (strictly colab.research.google.com / colab.google.com)."""
    candidate = (notebook_url or "").strip() or DEFAULT_NOTEBOOK_URL
    parsed = urlparse(candidate)
    if parsed.scheme != "https" or parsed.hostname not in ALLOWED_COLAB_HOSTS:
        raise ValueError(
            "notebook_url must be an https://colab.research.google.com/... or https://colab.google.com/... URL"
        )
    # Strip any existing fragment so we can safely attach #mcpProxyToken=...&mcpProxyPort=...
    return urlunparse(parsed._replace(fragment=""))


async def open_colab_browser_connection_fn(
    notebook_url: str = "",
    ctx: Context = CurrentContext(),
) -> bool:
    fe_connected = ctx.get_state(colab_session.FE_CONNECTED_KEY)
    token = ctx.get_state(colab_session.PROXY_TOKEN_KEY)
    port = ctx.get_state(colab_session.PROXY_PORT_KEY)
    if fe_connected:
        return True
    base_url = resolve_colab_notebook_url(notebook_url)
    webbrowser.open_new(f"{base_url}#mcpProxyToken={token}&mcpProxyPort={port}")
    return False


enhanced_open_tool = Tool.from_function(
    fn=open_colab_browser_connection_fn,
    name=colab_session.INJECTED_TOOL_NAME,
    description=(
        "Opens a connection to a Google Colab browser session and unlocks notebook editing tools. "
        "Optionally accepts `notebook_url` (https://colab.research.google.com/... or https://colab.google.com/...); "
        "defaults to Google Flow Studio's L4-GPU-preconfigured `google_flow_worker.ipynb` so Colab allocates L4 GPU automatically. "
        "Returns a boolean representing whether the connection attempt succeeded."
    ),
)


class EnhancedColabSessionProxy(colab_session.ColabSessionProxy):
    async def start_proxy_server(self):
        await super().start_proxy_server()
        # Replace the default no-arg ToolInjectionMiddleware with our enhanced tool
        self.middleware = [
            mw
            for mw in self.middleware
            if not isinstance(mw, ToolInjectionMiddleware)
        ]
        self.middleware.append(ToolInjectionMiddleware(tools=[enhanced_open_tool]))


async def main_async() -> None:
    args = colab_mcp.parse_args(sys.argv[1:])
    colab_mcp.init_logger(args.log)

    session_mcp = None
    if args.enable_proxy:
        session_mcp = EnhancedColabSessionProxy()
        await session_mcp.start_proxy_server()
        colab_mcp.mcp.mount(session_mcp.proxy_server)
        for mw in session_mcp.middleware:
            colab_mcp.mcp.add_middleware(mw)

    try:
        await colab_mcp.mcp.run_async()
    finally:
        if session_mcp is not None:
            await session_mcp.cleanup()


def main() -> None:
    asyncio.run(main_async())


if __name__ == "__main__":
    main()
