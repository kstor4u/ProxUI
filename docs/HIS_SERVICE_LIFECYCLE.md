# HIS service lifecycle — design and safety contract

**Status:** architecture proposal; no remote installation or reconfiguration is enabled by this document.

## 1. Current implementation boundary

ProxUI currently has three distinct HIS-related layers:

- `backend/src/services/his/catalog.ts`: descriptive catalogue of services, guest kinds/IDs, configuration keys, risk labels and conceptual operations. Every entry is marked `execution: 'catalog-only'`.
- `backend/src/services/his/client.ts` and `backend/src/routes/his.ts`: mTLS client and administrator-facing status workflow. The remote agent protocol currently supports only `status` for its fixed allowlist.
- `backend/src/services/his/contracts.ts`: an unmounted future job-request schema. It is not an executable API and must not be treated as permission to invoke the agent.

The HIS installer remains the source of truth for installation behavior, defaults and dependencies. ProxUI must not reimplement installer business logic.

## 2. Service model

The catalogue should evolve toward a versioned, declarative descriptor. Each service descriptor should contain:

| Field | Meaning |
| --- | --- |
| `id` | Stable, lowercase identifier; never a shell token or executable name. |
| `displayName`, `description` | UI metadata. |
| `kind` | `ct`, `vm`, `host`, `embedded` or `dynamic`. |
| `guest` | Optional guest kind and default guest ID; dynamic services have no fixed ID. |
| `configKeys` | Exact HIS answer-schema keys owned by this service. |
| `defaultMode` | HIS mode/boolean exactly as defined by the installer schema. |
| `dependencies` | Explicit service IDs and dependency conditions. |
| `capabilities` | Separate read-only status, install, reconfigure and remove declarations. |
| `risk` | Informational risk classification; never a substitute for authorization. |
| `statusProbe` | Optional fixed agent probe ID, only when supported by the deployed agent. |
| `schemaVersion` | Version of the descriptor contract. |

Do not infer dependencies from display names or guest IDs. Extract and review them against the actual installer functions/modules before encoding them. Embedded services (for example Portal/CrowdSec in SWAG and ARR in Docker) must be represented as children of their host service, not as independent guests. Dynamic webapps require a separately allocated identity and explicit per-instance metadata.

## 3. Keep four kinds of state separate

1. **Catalogue state:** what can exist and which capabilities are designed/supported.
2. **Observed state:** what the Proxmox inventory and fixed status probes actually report, including observation time and source.
3. **Desired state:** the user's requested service selection and typed configuration.
4. **Operation state:** a persisted plan/job and its lifecycle.

Never present a catalogue entry as installed merely because it exists in the catalogue. Never infer application health from a VM/CT power state. A missing or stale probe is `unknown`, not `stopped`.

## 4. Read-only discovery flow (first implementation tranche)

1. Authenticate the user and resolve only Proxmox targets owned by that account.
2. Return the static, versioned catalogue and the exact capabilities currently supported by the connected agent.
3. Read Proxmox guest inventory using the existing typed Proxmox client.
4. Correlate fixed guest IDs only as hints; handle renamed/reassigned IDs and collisions explicitly.
5. Request only allowlisted status probes through mTLS. Do not query arbitrary guest commands.
6. Return normalized results with `observedAt`, source, freshness and a confidence/unknown state.
7. Audit administrator status requests without storing secrets or raw command output.

This tranche must remain read-only. It can be implemented and tested independently of remote installation.

## 5. Planning flow (not execution)

When planning is introduced, the UI should submit a desired selection and typed values, not commands:

1. Validate every service ID against the versioned catalogue.
2. Validate each service's parameters against its dedicated strict schema. Unknown keys are rejected.
3. Expand dependencies and embedded-service relationships.
4. Detect conflicts: duplicate guest IDs, incompatible network/IP choices, unavailable storage/templates, insufficient RAM/CPU/disk, missing prerequisites and unsupported agent capabilities.
5. Produce a deterministic plan with ordered steps, explicit side effects, risk, resource estimates, required permissions and rollback limitations.
6. Bind the plan to the target identity and a digest of the normalized inputs. Expire plans after a short bounded period or when inventory/configuration changes.
7. Require a fresh preview and explicit user confirmation before any future mutation.

Planning must not call HIS functions or enqueue agent jobs.

## 6. Future execution gate

Remote mutations are **not implemented**. Before adding them, all of the following are required:

- A separately versioned agent protocol with fixed operation IDs and per-service typed parameter schemas.
- No caller-controlled shell, executable, path, environment, guest ID or raw HIS `--run` function name.
- Dedicated fixed wrappers/adapters; `shell=False`; bounded runtime, output, concurrency, queue and rate.
- Strong target binding, mTLS identity, replay/idempotency protection and revocation.
- Server-side authorization on every request; least-privilege role and target ownership checks.
- Persisted approval record bound to the exact plan digest, target and operation; destructive operations require a second explicit confirmation.
- Durable job states, audit trail, cancellation semantics and safe retry policy.
- Preflight checks and explicit handling of partial failure. Do not claim rollback where HIS has no reliable rollback.
- Backup/restore strategy for affected data and configuration, plus tested recovery procedures.
- Integration tests on a disposable Proxmox environment and completion of `installer/docs/HIS_AGENT_PREPROD_VALIDATION.md`.
- Human GO before enabling the service or opening firewall access.

The existing local HIS interface `install.sh --run <fonction>` is a privileged local administration interface. It must never be exposed through the network agent or populated from remote input.

## 7. Recommended implementation sequence

| Phase | Deliverable | Mutation allowed? |
| --- | --- | --- |
| A | Reconcile catalogue with HIS answer schema and module behavior; document reviewed dependencies and embedded services. | No |
| B | Read-only discovery endpoint and inventory correlation with freshness metadata. | No |
| C | UI service inventory and detailed status views, including unknown/stale states. | No |
| D | Typed desired-state editor and deterministic dependency/resource planner. | No |
| E | Approval, audit, idempotency and recovery design review; disposable-host test plan. | No |
| F | Narrow agent operations, one service at a time, only after all gates pass. | Only explicitly approved operations |

## 8. Acceptance criteria for phases A–D

- Catalogue IDs are unique and every config key exists in the HIS answer schema.
- Default modes preserve the distinction between `prompt`, `keep`, `run`, `cleanup`, `remove`, `skip` and boolean defaults.
- Every dependency points to a known service; cycles are rejected.
- Embedded services never allocate a guest independently.
- Dynamic services cannot be mistaken for fixed guest IDs.
- Account ownership and administrator permissions are tested on every route.
- No discovery or planning route can submit an agent job or invoke an installer function.
- Missing agent, stale status and unsupported probe all produce explicit unknown/unavailable states.
- CI tests validate schemas, graph integrity, ownership, authorization and read-only behavior.

## 9. Known catalogue reconciliation issue

The current catalogue's `operations` arrays describe conceptual service lifecycle operations, while `execution: 'catalog-only'` and the agent's actual `status`-only protocol prohibit execution. Keep these concepts visibly separate in API/UI responses. Prefer explicit fields such as `plannedCapabilities` and `availableCapabilities` over a single ambiguous `operations` list before exposing a richer service API.
## 7. Declarative operation intent (V0.4.1)

The module `backend/src/services/his/contracts.ts` now defines a strict, versioned intent model for `install`, `reconfigure`, `update` and `remove`. The caller supplies only the service ID, operation, exact target identity (`serverId`, guest type/ID and runtime `instanceId`) and an empty typed-parameters object until per-service schemas exist.

The server-side pure builder derives risk from the catalogue and derives fixed preconditions/effects from the operation. Every intent requires human approval; removal additionally requires backup review and a second confirmation. Unknown fields, command-like parameters, arbitrary operation names and invalid guest IDs are rejected.

This is a **planning data contract only**:
- it is not mounted on an HTTP route;
- it does not create a job, contact the mTLS agent, call the installer or mutate Proxmox;
- an operation is rejected unless the service catalogue explicitly declares that capability;
- `update` is represented by the contract but remains unavailable for current services until their catalogue capability and update semantics are reviewed;
- service-specific parameters remain closed/empty until dedicated strict schemas and installer mappings are implemented.

The model is deliberately not an execution API. The execution gate in section 6 remains fully in force.


## 10. Orchestration contrôlée V0.4

Le détail du contrat et des routes est décrit dans [HIS_ORCHESTRATION_V04.md](./HIS_ORCHESTRATION_V04.md). Le flux logiciel est désormais : intention stricte → plan déterministe → préconditions explicites → empreinte SHA-256 → approbation administrateur → verrou de concurrence sur la cible. La création du plan et son approbation ne lancent aucun job.

Les plans sont isolés par propriétaire, idempotents par clé, expirent après 30 minutes et conservent un journal des décisions. L'approbation est refusée si l'empreinte a changé, si le plan a expiré, si la cible est ambiguë, si l'inventaire est incomplet ou si une précondition échoue. La suppression nécessite une attestation humaine de revue de sauvegarde et la seconde confirmation exacte.

L'API expose des routes fixes de planification, approbation, rejet, annulation et demande d'exécution. La route d'exécution renvoie toujours `423 Locked`; la reprise distante est également fermée. Il n'existe aucun worker de mutation ni mapping d'installation actif. Le verrou enregistré protège la concurrence des plans approuvés et ne doit pas être interprété comme un verrou d'exécution agent.

Les tests automatisés couvrent le calcul du plan, les préconditions, les services intégrés et les gardes de routes. La validation sur Proxmox jetable, les scénarios d'échec/récupération et la revue sécurité restent obligatoires avant toute activation ultérieure.
