# Tide3D engineering baseline

Read [RFC v1](docs/architecture-rfc-v1.zh-CN.md) and the [current plan](docs/engine-plan.zh-CN.md) before architecture or feature work. Identify the milestone, what an agent can verify and the command that proves it. Record gaps and proposed departures from the RFC explicitly.

Prioritize the AI authoring and verification loop. Keep TypeScript on one vocabulary shared by `@tide3d/three` and `@tide3d/engine`. Keep the Rust engine usable without JavaScript or a DOM. For the Alpha-1 acceptance scenario, see [the task breakdown](docs/alpha-1.zh-CN.md) and `cargo tide verify alpha-1`. Preserve the existing GPU, world and mobile regression suites. Separate logic, rendered views and interactive host results when reporting evidence.
