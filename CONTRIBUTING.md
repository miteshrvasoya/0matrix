# Contributing

## Development Setup

1. Clone repository.
2. Install Node.js 20+.
3. Optional: install Go 1.21+ for the Go SDK parity checks.

```bash
npm install
npm run build
npm test
```

## Guidelines

- Keep the project serverless and storage-agnostic.
- Preserve the host/library boundary:
  - Host owns execution, DB, and metrics collection.
  - Library owns route selection logic only.
- Maintain deterministic behavior where required (tie-breakers and fixtures).
- Add tests for all behavior changes.

## Running Tests

GitHub Actions runs the same checks on every push and pull request.

```bash
npm run build
npm test
cd sdk/go && go test -modfile=go.ci.mod ./...
```

The Go job uses `sdk/go/go.ci.mod` because the checked-in `go.mod` still carries a publish-time placeholder module path.

## Pull Requests

- Describe strategy or API impact.
- Include before/after benchmark notes when changing algorithm behavior.
- Keep docs in sync with implementation.

## Versioning

Use semantic versioning:

- `MAJOR`: breaking API/behavior contracts
- `MINOR`: new strategies or backward-compatible features
- `PATCH`: bug fixes and internal improvements
