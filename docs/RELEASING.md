# Releasing the MCP server (PyPI and MCP Registry)

The MCP server is published as the PyPI package **`zoom-g6-mcp`** and listed in the
[MCP Registry](https://registry.modelcontextprotocol.io) as **`io.github.emapasq/zoom-g6-mcp`**.
Publishing is done by the GitHub Actions workflow [`.github/workflows/publish-mcp.yml`](../.github/workflows/publish-mcp.yml),
which runs **only when a version tag is pushed** (`v0.1.0`, `v0.2.0`, …). Nothing is published otherwise.

## One-time setup

1. **PyPI account**: create one at <https://pypi.org> and turn on two-factor authentication.
2. **Trusted publisher on PyPI** (no password or token stored on GitHub): on PyPI, *Your account → Publishing →
   Add a new pending publisher → GitHub*, with:
   - PyPI project name: `zoom-g6-mcp`
   - Owner: `emapasq`
   - Repository name: `zoom-g6-control`
   - Workflow name: `publish-mcp.yml`
   - Environment name: `pypi`
3. **GitHub environment**: in the repository, *Settings → Environments → New environment*, name `pypi`. Optionally
   add yourself under *Required reviewers*: every release then waits for your approval before anything is uploaded.

The MCP Registry needs no setup: the workflow logs in with GitHub OIDC, which proves the `io.github.emapasq`
namespace, and the registry checks the `mcp-name` line at the end of `mcp-server/README.md` (the PyPI description).

## Each release

1. Set the same version in three places:
   - `mcp-server/pyproject.toml` → `version`
   - `mcp-server/server.json` → `version` and `packages[0].version`
2. Commit, then create and push the tag:
   ```bash
   git tag v0.1.0
   git push origin v0.1.0
   ```
3. The workflow checks that the tag and the three versions match (it stops otherwise), runs the tests, builds,
   uploads to PyPI, then publishes `server.json` to the MCP Registry.
4. Check the result: <https://pypi.org/project/zoom-g6-mcp/> and the registry
   (`https://registry.modelcontextprotocol.io/v0/servers?search=zoom-g6`).

A version cannot be uploaded to PyPI twice: to fix a release, publish a new version.

## After the first release

The install instructions can then offer the one-line setup, for example in Claude Desktop:

```json
{ "mcpServers": { "zoom-g6": { "command": "uvx", "args": ["zoom-g6-mcp"] } } }
```

Add it to the READMEs only once the package is on PyPI.
