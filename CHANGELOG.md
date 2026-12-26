# Change Log

All notable changes to the `HomeKitDevice` module are documented in this file.

## 2026.12.27

### Changed

- Made initial values explicit for lifecycle fields and local variables without changing device behaviour.

## 2026.12.20

### Changed

- Limited publication cancellation to standalone HAP devices and serialised all unpublish attempts through one cleanup method
- Tracked each nested message once under its immediate caller and allocated cross-device wait tracking only when needed

### Fixed

- Validated SET changes against required metadata and standalone pairing fields before calling handlers. SET now snapshots matching values together so cloning failures cannot leave partial writes and later payload changes cannot alter the commit.
- Kept UPDATE hooks, device state and bridged cache writes in sync when an online or offline notification fails
- Prevented failed HAP cache snapshots from blocking shutdown cleanup or causing repeated shutdown attempts, and skipped snapshots during removal
- Propagated ignored direct recursive instance calls to the owning hook so failed SET operations leave device data unchanged
- Preserved the replacement device's message routing and listeners when a previous instance is removed after shutdown
- Treated a null result from `lastHistory()` as an empty history so the first entry can be stored
- Made `removeService()` and `removeCharacteristic()` return `false` for foreign or previously removed instances

## 2026.12.05

### Fixed

- Removed cached Eve history services by UUID when history is disabled, including after a restart without registered Eve types, preventing empty history services from invalidating HAP configuration.

## 2026.11.09

### Added

- Added active HomeKit and Matter protocols to debug setup details

### Changed

- Grouped setup results and diagnostics into one ordered summary; onAdd/onUpdate stack traces now use debug logging

## 2026.11.06

### Changed

- Renamed availability message values from `HomeKitDevice._online` / `HomeKitDevice._offline` to `HomeKitDevice.online` / `HomeKitDevice.offline`, retaining listener and `onMessage()` dispatch; callers using literal strings must update them, while `ONLINE` / `OFFLINE` constant users require no changes

## 2026.11.05

### Fixed

- Kept complete HAP write callbacks in the device lifecycle queue so source updates cannot interleave between an accepted SET and its callback's state publication

## 2026.10.29

### Fixed

- Translated ordinary HAP read/write callback failures and Matter command failures into the registering protocol's error status, retaining original causes and explicit protocol errors without changing internal lifecycle dispatch
- Preserved callback receivers, arguments, results and cached registration behaviour while applying protocol error handling

## 2026.10.26

### Added

- Added primary and hidden flags to service setup options, applying explicit booleans to new and cached services while preserving omitted flags

- Accepted custom service definitions in `addService()` with required and optional characteristic types, runtime-local registration, name/UUID conflict checks and retry after failed construction

### Fixed

- Checked resolved service UUIDs and requested subtypes before registration or Eve configuration, retaining cached service identity without requiring the original constructor

### Changed

- Owned temporary service options through a private symbol instead of HomeKitHistory.EVE_OPTIONS, retaining deferred history linking and removing the annotation after setup

- Moved HomeKitHistory configuration into the fourth argument's `history` field; callers must wrap former direct history payloads in `{ history: options }`, including `{ history: {} }` for defaults

## 2026.10.25

### Added

- Accepted custom characteristic definitions in `addCharacteristic()`, registering named types within the current HAP runtime while reusing existing service characteristics by UUID
- Retained constructor-based calls and rejected conflicting names without replacing registered types

### Fixed

- Rejected missing or mismatched characteristic UUIDs returned by a service before type registration, handler binding, property changes or initial-value updates, while accepting cached instances by UUID

- Left custom type names unregistered when characteristic construction fails, allowing corrected definitions to retry without restarting

- Rejected custom definitions that reuse a registered UUID under another name, including standard HAP UUIDs and differences in letter case, before changing the service

### Changed

- Kept custom characteristic registration close to the existing constructor pattern, leaving property validation to HAP without deep cloning developer-owned definitions

- Made shutdown regression tests portable to Windows through IPC-triggered handlers while retaining native SIGTERM delivery on POSIX systems

## 2026.10.18

### Fixed

- Deferred current-value validation while applying characteristic props with a finite numeric initial value, avoiding construction-default clamping diagnostics without shared HAP prototype overrides
- Kept initial-value validation in HAP against final props, preserving format changes and preventing emission of out-of-range initial values

## 2026.10.17

### Changed

- Expanded regression tests to exercise every public method, including HAP helpers, names, timer contracts, setup summaries, Eve integration, and cleanup failures
- Centralised UPDATE, SET, and HISTORY payload validation in dispatch so wrappers and direct messages follow the same rules
- Consolidated timer scheduling while preserving one-shot, repeating, and delayed repeating behavior
- Consolidated full and partial device-data validation while preserving required fields and standalone pairing checks
- Consolidated message ownership checks, hook/listener invocation, and teardown timer cleanup while preserving message results and lifecycle ordering
- Stored registered message listeners in nested Maps while preserving handler order, context binding, deduplication, and lifecycle dispatch

### Fixed

- Collected nested message failures before parent hook commits so rejected SET commands do not update stored values, while remaining handlers and cleanup still complete
- Cleared UUID routing and registered listeners unconditionally during REMOVE, including listeners registered after SHUTDOWN
- Rejected duplicate UUIDs during construction instead of replacing the existing registered device and losing its lifecycle ownership
- Rejected timer creation and reset once shutdown or removal starts, including attempts from callbacks resuming after teardown
- Allowed inherited static message calls on subclasses to use the shared device registry and listeners
- Isolated listener dictionaries from inherited properties so reserved UUIDs and message types cannot modify Object.prototype or resolve unintended listeners
- Persisted bridged HAP base metadata after onAdd completes even when setup makes no other cache changes
- Detached values committed by SET from caller-owned objects and arrays so later caller mutations cannot change stored device data
- Replaced non-numeric and non-finite history timestamps with the current epoch time so accepted records remain valid on reload
- Distinguished undefined values from the string 'undefined' when detecting updates, filtering history, and persisting accessory context

## 2026.10.11

### Fixed

- Made overlapping runtime and application shutdown calls await the same pending cleanup without making device hooks wait on their own shutdown
- Included independently started instance cleanup and devices registered during a pending global shutdown before completing the broadcast
- Ordered cancellation, late publication, and REMOVE unpublish attempts together, and preserved cancellation cleanup when publication rejects concurrently
- Released pending standalone HAP publication waits on shutdown so queued device cleanup can finish without waiting for publication
- Prevented standalone publication after a shutdown request during setup, suppressed cancelled setup success, and unpublished cancelled accessories again on late publication completion
- Added regression coverage for SIGTERM process exit and GPIO cleanup, queued setup hooks, repeated shutdown requests, and late publication success or failure

### Changed

- Removed the lifetime runtime shutdown guard; repeated broadcasts await the existing lifecycle queues, while per-device lifecycle state prevents duplicate hooks

## 2026.10.10

### Fixed

- Dispatched global shutdown notifications independently so a stalled device queue or rejecting hook cannot delay cleanup of other devices
- Allowed nested messages to execute inside their owning operation independently of message type; awaited all descendant work before releasing the queue slot and propagated nested failures
- Preserved committed device state across overlapping UPDATE and SET messages by ordering all externally submitted messages per device, including hooks and cache persistence
- Ordered REMOVE and SHUTDOWN after pending lifecycle work and prevented later state changes from restoring removed or shut-down device state
- Kept queued lifecycle work running after a preceding dispatch rejects
- Ordered complete device setup through registration, the initial UPDATE, and publication so teardown cannot overtake pending registration and initial setup cannot overwrite later updates
- Allowed HomeKitDevice timer updates created by suspended hooks to queue independently instead of rejecting them as reentrant
- Detected cross-device lifecycle wait cycles between independently active queues and rejected the cycle-closing submission
- Rejoined the nearest active owner when a callback retains the context of an already finished child, preserving sibling submission order
- Added regression coverage for overlapping updates, nested writes, SET commits, setup and teardown ordering, failures, timers, and lifecycle wait cycles

### Changed

- Retained the global shutdown-fired guard for once-only runtime broadcasts, with per-device teardown state preventing repeated device cleanup
- Used the same queue for GET, TIMER, HISTORY, and custom messages, without SET-specific scheduling or reporting helpers
- Removed message-type restrictions from nested queue admission; state and resource handlers prevent overlapping ownership while ordinary handlers can submit nested writes
- Returned the tracked dispatch promise directly from lifecycle APIs so ignored nested write failures propagate to their owner without an unobserved async wrapper rejection

## 2026.10.09

### Fixed

- Skipped automatic SET updates to `deviceData` when a hook or registered handler throws or rejects
- Propagated SET dispatch rejections through `set()` while preserving asynchronous completion and existing validation behaviour
- Preserved scalar results from named message hooks and registered handlers when the other source has no hooks
- Retried a failed bridged HAP cache write once within message dispatch, including thrown errors and rejected promises, and reported errors when both attempts failed
- Logged direct timer callback failures while preserving one-shot cleanup and repeating timer recovery
- Added regression coverage for scalar responses, HAP cache retries, and timer error logging

### Changed

- Changed message dispatch and its public wrappers to reject with the original handler error instead of returning `false`, preserving remaining handler execution and lifecycle cleanup; callers must handle rejected promises
- Kept successful GET results such as `false` distinct from failures and stopped setup publication after rejected ADD or initial UPDATE dispatch
- Added module purpose comments to the tests and ESLint configuration and replaced test template literals with string concatenation

## 2026/10/05

### Fixed

- Caught synchronous timer callback errors through the existing promise chain, ensuring one-shot timers are removed and repeating timers can continue after a failure
- Added regression tests for one-shot cleanup and repeating timer recovery after synchronous callback errors
- Deduplicated lifecycle hooks and registered handlers by function and context identity, preventing distinct closures, prototype overrides, and listener objects from being skipped

### Changed

- Simplified lifecycle hook dispatch into one invocation and error-handling loop while preserving live subclass-to-base prototype traversal
- Removed the unused direct inline-function dispatch path while retaining registered function handlers
- Added tests for lifecycle hook ordering, awaited execution, argument and receiver preservation, inherited hooks, live prototype changes, deduplication, failure isolation, and result handling

## 2026/09/21

### Changed

- Added JSDoc contracts for device data, representation setup, lifecycle and message routing, timers, HAP helpers, Matter cluster configuration, and internal validation and persistence helpers

## 2026/09/17

### Added

- Added `addMatterCluster()` to configure and merge initial cluster state and Matter command handlers before registration

## 2026/09/12

### Added

- Added the `externalPublish` option for Homebridge HAP accessories, creating the platform accessory before `onAdd()` and publishing it externally only after its services, controllers, and initial state have been configured
- Added optional persistence for selected `deviceData` fields under the context key defined by static `PERSISTENCE_NAMESPACE` (defaulting to `HomeKitDevice`), including constructor restoration, initial HAP and Matter registration data, HAP cache detection, and batched Matter updates

### Changed

- Unified external Homebridge and standalone HAP publication logging and failure handling
- Combined HAP and Matter removal into the shared lifecycle teardown while retaining their protocol-specific unregister APIs
- Renamed `#updateAccessoryInformation()` to `#updateAccessoryMetadata()` and unified validated HAP and Matter metadata mapping in one synchronisation pass

### Fixed

- Restricted Homebridge HAP cache snapshots and `updatePlatformAccessories()` calls to cached bridged accessories, excluding externally published accessories
- Prevented externally published HAP accessories from being passed to Homebridge's bridged-accessory unregister API
- Ensured Matter unregistration still runs when HAP unregistration fails for a dual-protocol accessory

## 2026/09/11

### Changed

- Honoured Homebridge's optional `api.isHapEnabled()` result before exposing HAP, restoring cached HAP accessories, or creating new HAP platform accessories, while retaining HAP-by-default compatibility with older Homebridge versions
- Separated standalone HAP-NodeJS and Homebridge platform accessory creation into explicit backend paths
- Restored the Homebridge HAP registration boundary so cached accessories are reconfigured without being registered or rolled back as new accessories
- Added `matterDeviceType` so the base class creates the minimum Matter descriptor before `onAdd()`, allowing subclasses to complete it before registration
- Prevented `onAdd()` from running when HAP and Matter setup leave no usable accessory representation
- Restored setup logging to use `hapAccessoryName` when supplied and the device description when it is omitted

## 2026/09/09

### Changed

- Required Homebridge's `api.isMatterEnabled()` to return true before exposing Matter or restoring cached Matter accessories
- Replaced positional `add()` arguments with an options object containing `hapAccessoryName`, `hapCategory`, and `enableHistory`
- Passed `hapCategory` to newly created Homebridge platform accessories

## 2026/09/08

### Added

- Added initial Homebridge 2.x Matter boundary through `this.matter` and `this.matterAccessory`
- Added restoration of cached HAP and Matter representations through the existing constructor accessory argument
- Added Matter registration and unregistration to the existing `ADD` and `REMOVE` lifecycle flow
- Added tests covering combined Homebridge HAP/Matter operation and standalone HAP-NodeJS operation

### Changed

- Clarified that `backend` identifies the runtime: standalone HAP-NodeJS or Homebridge, with Homebridge optionally providing both HAP and Matter
- Restructured `add()` into standalone HAP-NodeJS, Homebridge HAP, shared HAP metadata/history, and Homebridge Matter phases
- Allowed Homebridge Matter-only devices to omit the HAP name/category without creating a HAP accessory or requiring `AccessoryInformation`
- Synchronised shared name, manufacturer, model, serial number, and firmware metadata to Matter during the existing `UPDATE` route
- Coalesced changed Matter metadata into one `updatePlatformAccessories()` call and retained retryable local values when that call fails
- Preserved HAP as the default for existing Homebridge `add()` calls and made `add(null)` the explicit Matter-only form
- Validated HAP information before registration, reported failed setup truthfully, and retained HAP when optional Matter registration fails
- Included HAP information and display-name changes in Homebridge cache update detection
- Registered shutdown handling once per runtime API source rather than only for the first backend encountered
- Made accessory UUID generation deterministic across the Homebridge HAP/Matter aliases and direct HAP-NodeJS, failing closed when generation is invalid
- Kept Matter registration state local to `add()` and cleared descriptors that fail registration
- Derived HAP and Matter readiness from their representation objects instead of parallel setup flags
- Simplified setup logging so the backend and registered HAP/Matter representations are each reported once
- Kept the existing lifecycle hooks, message types, and helper method names unchanged

## 2026/08/18

### Changed

- Updated `makeValidHKName()` to return `Unknown Device` when sanitisation leaves no valid HomeKit name

### Fixed

- Awaited standalone HAP-NodeJS accessory publication and unpublication so lifecycle completion and failures are handled deterministically
- Prevented a cancelled or replaced delayed repeating timer from creating an orphaned interval after its first callback
- Prevented history hooks from firing when a duplicate or invalid history entry was not submitted to storage

## 2026/05/09

### Changed
- Renamed HomeKit helper methods to `addService()`, `removeService()`, and `addCharacteristic()`
- Added `removeService()` helper for removing HomeKit services by instance or service type
- Added `removeCharacteristic()` helper for removing HomeKit characteristics by instance or characteristic type
- Added static `HomeKitDevice.LOGGER` support so subclasses can use a shared logger without receiving it through the constructor
- Changed unhandled internal message logging from warning to debug to reduce noise for optional message notifications
- Awaited online/offline message dispatch during device update processing so handlers complete in a deterministic order

## 2026/05/05

### Changed
- Refined shutdown handling:
  - Added internal guard flags to prevent duplicate shutdown execution
  - Ensures consistent cleanup across Homebridge and HAP-NodeJS backends
  - Retains existing `shutdown()` API without introducing additional helper methods

- Improved timer execution safety:
  - Prevent overlapping timer execution using internal `running` guard
  - Ensures one-shot timers are only removed after callback/message completion
  - Prevents race conditions between `removeTimer()` and in-flight executions

- Enhanced history change detection:
  - Introduced normalisation of object values before comparison
  - Prevents false-positive history entries due to key ordering differences

- Scoped message payload normalisation:
  - Only lifecycle messages (`ADD`, `UPDATE`, `REMOVE`, `SET`) auto-normalise to `{}` when undefined/null
  - Prevents unintended mutation of custom or non-lifecycle message payloads

### Fixed
- Fixed potential timer race condition where removal could occur before async execution completed
- Fixed history comparison inconsistencies with nested object values
- Fixed minor internal message handling edge cases during lifecycle dispatch

### Cleaned
- Removed dead/unused inline variables and minor structural inconsistencies
- Standardised inline validation patterns across timer configuration
- Minor internal refactoring for consistency with project coding style

## 2026/04/28

### Changed
- Centralised shutdown handling across **Homebridge** and **HAP-NodeJS** backends.
- Added guarded, idempotent shutdown logic to ensure device cleanup is only executed once.
- Replaced separate signal/platform handlers with a unified internal shutdown dispatcher.
- Improved reliability of device teardown (timers, listeners) during process exit.

## 2026/03/20

### Changed
- Improved handling of EveHome linking during device initialisation.
- Services are linked when `eveHistory === true` and fully unlinked when disabled.
- EveHome history service and associated Eve-specific characteristics are now removed automatically when `eveHistory` is disabled.

## 2026/03/04

### Added
- Added automatic shutdown detection within `HomeKitDevice`.
- When running under **Homebridge**, the module now listens for the platform `shutdown` event.
- When running under **HAP-NodeJS**, the module now listens for `SIGTERM` and `SIGINT` process signals.
- Registered devices are notified of shutdown via the `.SHUTDOWN` lifecycle message, allowing them to perform cleanup before the process exits.

### Changed
- Shutdown propagation is now handled internally by `HomeKitDevice`.

## 2026/03/03

### Added
- Added `HomeKitDevice.SHUTDOWN` lifecycle message type.
- Introduced `shutdown()` wrapper method to trigger controlled runtime teardown.
- Added `onShutdown(message)` lifecycle hook for subclass-specific shutdown logic.
- Implemented internal device-scoped timer system with three firing patterns: delay-only, interval-only, and delay+interval
  - Timer callbacks support direct callback execution or message-driven dispatch via `options.message` payload
  - Non-blocking execution model prevents interval stalling if timer handlers take time
  - `addTimer(timerHandle, options, callback)`
  - `removeTimer(timerHandle)`
  - `hasTimer(timerHandle)`
- Added `HomeKitDevice.TIMER` message type.
- Added `onTimer(message)` lifecycle hook for message-driven timer handling.
- Automatic cleanup of all registered timers during `.SHUTDOWN` and `.REMOVE`.

### Changed
- Refined lifecycle model to clearly distinguish between `.REMOVE` (permanent deregistration) and `.SHUTDOWN` (runtime teardown only).
- Integrated timer execution with the unified `.message()` dispatch system when no callback is supplied.
- Updated README documentation to reflect the enhanced lifecycle and scheduling architecture.

## 2025/11/24
- Improved error handling under HomeBridge 2.0 when registering an existing accessory. This appears due to change in HAP-NodeJS 1x vs 2.x library

## 2025/07/29

### Changed
- `HomeKitDevice.EVEHOME` replaces `HomeKitDevice.HISTORY` as the standard reference for Eve-compatible history modules.

## 2025/07/07

### Changed
- Improved `HomeKitDevice.message()` to avoid duplicate handler registration by checking for existing `{ handler, context }` using `=== undefined` for explicit comparison.
- Simplified registration checks by using inline conditional logic for detecting plain objects and function-based handlers.
- Refactored `callLifecycleHook()` to:
  - Traverse prototype chain from instance to base class for method resolution.
  - Use a `Set` to track and prevent duplicate function/context calls.
  - Improve error logging with clearer context labels.
- Unified lifecycle hook dispatch for string-based, function, and array-of-handlers invocation models.
- Applied optional chaining consistently throughout message routing and lifecycle handling logic.

## 2025/06/28

### Added
- EveHome command handling is now routed via `.message()` using `HomeKitDevice.HISTORY.GET` and `.SET` message types.
- Devices can now respond to Eve-specific requests by implementing `onMessage(type, message)` instead of defining `getcommand`/`setcommand` callbacks.
- `addService()` accepts `eveOptions` object to defer Eve linkage until `.add()` completes.

### Changed
- `HomeKitDevice.HISTORY` replaces `HOMEKITHISTORY` as the standard reference for Eve-compatible history modules.

## 2025/06/27

### Added
- Added `get()`, `set()`, and `history()` wrapper methods to simplify triggering standard lifecycle message flows.
- Added automatic deduplication and time patching logic for `.HISTORY` messages.

### Changed
- Refactored `.message()` to consolidate dynamic and static handler calls using a unified `callHandler()` helper.
- Optional chaining (`fn?.(...args)`) now used in `callHandler()` to simplify function existence checks.
- `methodName` is now extracted via regex only if `type` is a string; added fallback logging for invalid or unknown message types.
- Dynamic methods (e.g., `onAdd`, `onSet`) and static handlers now both update `handled` consistently after invocation.
- Internal `deviceData` is now updated after `.SET` message handlers complete, preserving legacy behavior.

### Fixed
- Fixed a regression where `type.match(...)` could throw when `type` was not a string.
- Fixed `get()` not returning values from `onGet` or static handlers due to missing `return`.

## 2025/06/26

### Added
- Added `onSet(message)` and `onGet(message)` lifecycle hooks for direct handling of `.SET` and `.GET` messages.
- Instance `.message()` now supports `.SET` and `.GET` with dedicated handling and fallback to `onMessage()`.
- Updated README with full lifecycle hook and static constant reference tables.

### Changed
- Consolidated internal `.message()` dispatch logic to reduce duplication and ensure consistent fallback behavior.

### Fixed
- `.GET` messages now return results from `onGet()` or registered handler properly.

## 2025/06/18

### Added
- `addHistory()` method to `HomeKitDevice`:
  - Supports safe history logging with change detection and optional force
  - Accepts either service or characteristic as target
  - Automatically adds `entry.time` if missing
- `onHistory(type, entry)` lifecycle hook:
  - Invoked after each successful history entry
  - Allows subclasses to respond to logged events
- `setupEveHomeLink(service, options)` method:
  - Conditionally links a service to EveHome if `deviceData.eveHistory` is enabled
  - Validates service ownership before linking
  - Can be called from `.onAdd()` for dynamic EveHome compatibility

## 2025/06/17

### Added
- `HomeKitDevice` now extends `EventEmitter`, allowing each device to emit and listen to events independently
- Internal device registry (`#deviceRegistry`) tracks all registered device instances by UUID
- Internal listener registry (`#listeners`) supports static registration of per-device message handlers
- Static `HomeKitDevice.message(uuid, type, message)` method sends messages to active device instances
- Instance `.message(type, message)` handles `UPDATE` and `REMOVE` messages directly, and delegates custom handling to `onMessage(type, message)`
- Lifecycle event listeners now automatically registered via `this.on(this.#uuid, this.message.bind(this))`

### Changed
- Removed `.set()` and `.get()` methods in favor of unified `.message()` dispatching for communication
- `remove()` now cleans up internal event listeners and deregisters device from the registry
- `uuid` and `platform` are now private fields (`#uuid`, `#platform`) for encapsulation

### Notes
- Devices no longer require a shared event emitter for messaging; all routing is internal
- Existing subclass methods `onAdd()`, `onUpdate(deviceData)`, `onRemove()`, and `onMessage(type, message)` remain supported

## 2025/06/16

### Added
- Defined static backend constants: `HomeKitDevice.HOMEBRIDGE` and `HomeKitDevice.HAPNODEJS`
- Added `backend` instance variable to reflect runtime context (`homebridge` or `hap-nodejs`)
- Introduced standardised async lifecycle hooks: `onAdd()`, `onUpdate(deviceData)`, `onRemove()`, `onMessage(type, message)`
- Exposed `message(type, message)` dispatcher with internal handling for `UPDATE` and `REMOVE`
- Added static constants: `HomeKitDevice.UPDATE`, `REMOVE`, `SET`, `GET`
- Added utility method `makeValidHKName()` for sanitising HomeKit display names
- Added `postSetupDetail()` for structured logging with optional log level and arguments
- Added helper methods: `addService()` and `addCharacteristic()` for simplified service/characteristic setup

### Changed
- Made `uuid` and `platform` private fields (`#uuid`, `#platform`) for encapsulation
- Refined backend detection and assignment to `backend` variable
- Replaced legacy methods (`setupDevice()`, `updateDevice()`, etc.) with unified `onX()` lifecycle hooks
- Standardised logging via `LOG_LEVELS` constants (`INFO`, `DEBUG`, `ERROR`, etc.)
- Lifecycle methods are now fully `async`-aware for subclass overrides
- Clarified runtime environment detection for Homebridge vs HAP-NodeJS

### Fixed
- Improved fallback logic for UUID generation using `crypto.randomUUID()` if HAP not available
- Fixed cloning of `deviceData` using `structuredClone()` to avoid shared object references
