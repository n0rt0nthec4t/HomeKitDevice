# HomeKitDevice

**Version:** 2026.10.26

`HomeKitDevice` is a shared base class for building accessories with Homebridge or standalone HAP-NodeJS. Homebridge accessories can expose HAP, Matter, or both through the same lifecycle and messaging API.

Subclasses define services, characteristics, Matter clusters, and device behavior. The base class handles identity, lifecycle ordering, message routing, metadata, selected state persistence, timers, and optional Eve-compatible history.

---

## Overview

All lifecycle transitions, internal events, and inter-device communication flow through the unified `message()` dispatch system.  
This ensures consistent execution ordering, prototype chain hook resolution, and centralised error handling across all device types.

The `HomeKitDevice` module provides:

- Lifecycle hooks (`onAdd`, `onUpdate`, `onRemove`, `onShutdown`, `onSet`, `onGet`, `onMessage`, `onHistory`, `onTimer`)
- Static and instance `.message()` routing
- Public wrapper methods (`add()`, `update()`, `remove()`, `shutdown()`, `get()`, `set()`, `history()`)
- Internal named timer system (`addTimer`, `removeTimer`, `hasTimer`)
- Safe HAP service/characteristic helpers and Matter cluster setup (`addService`, `removeService`, `addCharacteristic`,
  `removeCharacteristic`, `addMatterCluster`)
- EveHome-compatible history support (`history`)
- Internal device registry for UUID-based lookup and messaging
- Selected `deviceData` persistence through Homebridge HAP and Matter accessory context

Supports Homebridge plugins using `api.hap`, optional Homebridge 2.x `api.matter`, and standalone HAP-NodeJS environments.

---

## Construction

Device subclasses use the base constructor signature:

```js
HomeKitDevice.PLUGIN_NAME = 'homebridge-example';
HomeKitDevice.PLATFORM_NAME = 'ExamplePlatform';
HomeKitDevice.LOGGER = log;
let device = new MyDevice(accessory, api, deviceData, ['configuredName', 'inputSource']);
```

The optional `accessory` argument may be a Homebridge cached HAP accessory, a cached Matter accessory, or an array containing both. The `api` argument is the Homebridge platform API or a HAP-NodeJS API object. The `deviceData` object must contain the required fields listed below.

Only one instance may be registered for a generated UUID. Construction throws if that UUID is already registered, preserving the existing instance. Remove the existing instance before creating another for the same device.

The optional `persistedFields` array declares selected `deviceData` fields to store in Homebridge accessory context. It must contain unique, non-empty field names, and persisted values should be JSON-serialisable. The default location is `context.HomeKitDevice`, selected by static `PERSISTENCE_NAMESPACE`. Initial constructor data takes precedence, while absent declared fields are restored from cached HAP and then Matter context. Undeclared cached fields are ignored. New Homebridge representations receive initial values before registration or publication, and later changes are written during `UPDATE`. Bridged HAP and Matter use their respective cache APIs; standalone and externally published HAP do not provide durable context persistence. Subclasses may override `PERSISTENCE_NAMESPACE`, but should keep the value stable so existing cache data remains accessible.

Under Homebridge, `this.hap` references `api.hap` unless `api.isHapEnabled()` explicitly returns `false`. When `api.isMatterEnabled()` returns `true` and `api.matter` is available, `this.matter` references `api.matter`; otherwise it is `undefined`. The presence of `api.matter` alone does not enable Matter for a bridge. Standalone HAP-NodeJS instances never expose Matter.

Set `HomeKitDevice.LOGGER` before creating devices to make `this.log` available inside subclasses. The logger is shared rather than passed through each subclass constructor. Any supported logging functions it provides are attached to `this.log`; missing functions are left undefined, so subclasses should call them with optional chaining.

---

## Subclassing Example

```js
import HomeKitDevice from './HomeKitDevice.js';

export default class MyDevice extends HomeKitDevice {
  static TYPE = 'MyDevice';
  static VERSION = '2025.10.09';

  async onAdd() {
    this.myService = this.addService(this.hap.Service.Switch);
    this.addCharacteristic(this.myService, this.hap.Characteristic.On, {
      onSet: (value) => this.setSwitch(value),
      onGet: () => this.getSwitch(),
      props: { minStep: 1 },
      initialValue: false,
    });
  }

  async onUpdate(deviceData) {
    this.log?.debug?.('Updated deviceData', deviceData);
  }

  async onSet(message) {
    this.setSwitch(message);
  }

  async onRemove() {
    this.log?.info?.('Device removed');
  }

  async onMessage(type, message) {
    this.log?.debug?.('Received custom message', type, message);
  }

  onHistory(target, entry) {
    this.log?.debug?.('History logged for %s: %o', target.displayName, entry);
  }

  setSwitch(value) {
    this.log?.info?.('Switch set to:', value);
  }

  getSwitch() {
    return true;
  }
}
```

---

## Required `deviceData` Fields

Each device must include:

| Field            | Description                          |
|------------------|--------------------------------------|
| `serialNumber`   | Unique identifier for the device     |
| `softwareVersion`| Firmware or software version         |
| `description`    | User-visible description             |
| `manufacturer`   | Manufacturer name                    |
| `model`          | Model number                         |

---

### For Standalone HAP-NodeJS Only

Required in addition to the above:

| Field           | Description                                         |
|----------------|-----------------------------------------------------|
| `hkUsername`   | HomeKit MAC-style address (e.g. `11:22:33:44:55:66`) |
| `hkPairingCode`| HomeKit setup code (e.g. `123-45-678`)               |

---

## Homebridge Matter

Matter uses the existing lifecycle and message routing API; it does not add protocol-specific lifecycle hooks. Pass `matterDeviceType` to `add()` to request a new Matter representation. Before `onAdd()` runs, the base class creates `this.matterAccessory` with its device type, deterministic identity, common metadata, and context. The subclass then adds clusters, handlers, parts, and initial state during `onAdd()`. The completed descriptor is registered afterward through `api.matter.registerPlatformAccessories()`.

Homebridge platforms must call `add()` from or after `didFinishLaunching` when Matter is requested. Homebridge rejects Matter registration before its Matter manager is ready. `HomeKitDevice` logs that rejection and removes `this.matterAccessory`; a dual-protocol device continues as HAP, while Matter-only setup fails.

Homebridge retains HAP as the default, including existing calls that omit all `add()` options. Set `hapAccessoryName` to `null` explicitly to suppress creation of a new HAP representation and request a Matter-only device:

```js
await device.add({
  hapAccessoryName: null,
  matterDeviceType: this.matter.deviceTypes.OnOffSwitch,
});
```

A HAP accessory already restored through the constructor remains active even when `hapAccessoryName` is `null`; the option controls creation and does not remove cached representations.

HAP `AccessoryInformation` and EveHome history setup run whenever `this.accessory` exists, covering both Homebridge HAP and standalone HAP-NodeJS. They are skipped only for Matter-only devices because a Matter accessory does not contain HAP services. During the normal `UPDATE` route, shared device information is synchronised to both representations: `description` becomes the Matter `displayName`, and manufacturer, model, serial number, and software version are mapped to their corresponding Matter metadata fields. Changed Matter metadata and declared context fields are persisted with one `this.matter.updatePlatformAccessories()` call.

Matter command handlers should route device writes through the existing `set()` or `message(HomeKitDevice.SET, ...)` flow. Operational device state continues through `update()` and `onUpdate()`, where a subclass can call `this.matter.updateAccessoryState()` directly. Standalone HAP-NodeJS continues to require the HAP name and category.

When `remove()` is called, bridged HAP and Matter representations are unregistered through their respective Homebridge APIs, while standalone HAP-NodeJS accessories are unpublished. Homebridge currently owns the lifetime of published external HAP accessories and does not expose a corresponding public unpublish API, so they remain published until Homebridge shuts down. Existing HAP-only subclasses require no changes.

For combined exposure, a Matter registration failure is logged and the registered HAP representation remains available. Matter-only setup never reports success without a registered Matter representation; validation and representation failures return `false` or `undefined`. Errors from setup handlers reject the `add()` promise.

The host Homebridge platform should pass objects restored by `configureAccessory()` and `configureMatterAccessory()` through the constructor `accessory` argument. Pass one object for a single cached representation and combine both objects in one array for a dual-protocol device.

---

## Public Methods

### `add(options?)`

Creates and registers the representations requested by the device, then returns `true` when at least one valid representation is available. Validation and representation failures return `false` or `undefined`; errors from `onAdd()`, the initial `onUpdate()`, or their registered handlers reject the promise. `options` is a plain object with these fields:

- `hapAccessoryName` – HAP accessory name. Set this to `null` for Matter-only operation.
- `hapCategory` – HAP accessory category, passed to Homebridge and required by standalone HAP-NodeJS.
- `externalPublish` – When `true`, publish a new Homebridge HAP accessory independently after `onAdd()` and the forced initial update instead of registering it with the bridge. Defaults to `false` and is ignored by standalone HAP-NodeJS.
- `matterDeviceType` – Homebridge Matter endpoint type. When supplied, the minimum Matter descriptor is created before `onAdd()` and registered after the hook completes it.
- `enableHistory` – Whether to create EveHome history for a HAP representation. Defaults to `false`.

```js
await device.add({
  hapAccessoryName: 'Switch',
  hapCategory: this.hap.Categories.SWITCH,
  matterDeviceType: this.matter?.deviceTypes.OnOffSwitch,
  enableHistory: true,
});
```

External HAP accessories, such as televisions that must be paired separately, are fully configured before Homebridge publishes them:

```js
await device.add({
  hapAccessoryName: 'Television',
  hapCategory: this.hap.Categories.TELEVISION,
  externalPublish: true,
});
```

---

### `addService(service, name?, subtype?, options?)`

Adds the specified HAP service to the accessory if not already present.  
Returns the existing or newly created service instance.

Pass an existing HAP service type, or a custom definition:

```js
this.sensorService = this.addService({
  name: 'Custom Sensor',
  uuid: '12345678-1234-4123-8123-123456789ABC', // Use your project's permanent service UUID.
  required: [this.hap.Characteristic.StatusActive],
  optional: [this.hap.Characteristic.StatusFault],
}, this.deviceData.description, 'sensor');
```

The definition's `name` identifies the type; removing whitespace gives its registry
key (`this.hap.Service.CustomSensor`). The separate `name` argument names the
service instance, and `subtype` distinguishes multiple instances of that type.
`required` and `optional` are optional arrays of already-registered characteristic
constructors. Required characteristics are attached to new instances; optional
ones are advertised for later attachment. Required characteristics already added
by HAP, such as Name, are reused.

The first registration owns the characteristic lists. Keep definitions stable
after registration. Existing cached services are reused by UUID and requested
subtype without replacing their characteristics; use `addCharacteristic()` to
configure or extend those instances. Registry-name and UUID conflicts are rejected,
including attempts to reuse a standard service UUID under a new name. UUID
comparisons ignore letter case.

The resolved service's UUID and any explicitly requested subtype are checked
before registering a new type or applying service options. Construction or identity
failures throw and leave the new type name unregistered, allowing a corrected
definition to retry. Calls without a usable HAP accessory return `undefined`;
custom definitions also return `undefined` when the HAP Service API is unavailable.
Existing constructor-based calls and deferred Eve configuration remain supported.

The fourth argument accepts:

- `primary` — Explicit `true` or `false` sets or clears the primary service flag.
- `hidden` — Explicit `true` or `false` sets or clears the hidden service flag.
- `history` — HomeKitHistory options forwarded after `onAdd()` finishes. Use `{}` to request linking with default history options.

```js
this.sensorService = this.addService(this.hap.Service.TemperatureSensor, '', 1, {
  primary: true,
  hidden: false,
  history: { messages: this.message.bind(this) },
});
```

Flags apply to both new and cached services. Omitted flags leave the existing state
unchanged; omitted `history` does not request linking. Pending service options use
a module-private symbol owned by HomeKitDevice. After setup, only `history` is
forwarded to HomeKitHistory and the temporary annotation is deleted. HomeKitHistory
does not need to expose an options-storage key.

---

### `removeService(service, subtype?)`

Removes the specified HAP service from the accessory if present.  
Accepts either an existing service instance or a HAP service type with an optional subtype. Returns `true` when a service was removed.

---

### `addCharacteristic(service, characteristic, options)`

Binds a characteristic to the given service with handler and property options.

Pass an existing HAP characteristic type, or define a custom type inline:

```js
this.addCharacteristic(service, {
  name: 'Custom State',
  uuid: '12345678-1234-4123-8123-123456789ABC', // Use your project's allocated UUID.
  props: { format: this.hap.Formats.UINT8, perms: [this.hap.Perms.PAIRED_READ] },
  values: { OFF: 0, ON: 1 },
}, {
  onGet: () => this.deviceData.customState,
});
```

The custom definition requires `name`, a valid `uuid`, and default `props`; static named `values` are optional. Whitespace is removed from the name to form the runtime registry key, so this example registers `this.hap.Characteristic.CustomState`, including its `OFF` and `ON` constants. Allocate a permanent UUID for each custom type; the example UUID is illustrative.

The first registration supplies the type's defaults and constants. Later definitions with the same registry name and UUID reuse that type, and existing service characteristics are reused by UUID, including cached instances. Instance-specific overrides still belong in `options.props`. Definitions are scoped to the current HAP runtime; conflicting names and UUIDs registered under another name throw without replacing registered types. UUID comparisons ignore letter case, and the UUID check includes standard HAP types. Static `values` cannot overwrite constructor properties such as `UUID`, `name`, or `prototype`. Definitions are developer-owned constants: keep their properties stable after registration. HAP handles construction and property validation. A new type is registered only after successful attachment and resolution; if construction fails, a corrected definition can be retried without restarting.

The method checks that the resolved instance has the requested UUID before registering a new type or applying handlers, props and initial values. Missing or mismatched UUIDs throw; matching cached instances are accepted regardless of their constructor or UUID letter case. The method returns the resolved characteristic instance. Calls without a usable HAP service return `undefined`; custom definitions also return `undefined` when HAP is unavailable, including Matter-only devices.

Supported `options`:

- `onSet(value)` – Called when HomeKit sets the characteristic value
- `onGet()` – Called when HomeKit reads the characteristic value
- `props` – Defines characteristic metadata (`minStep`, `unit`, `minValue`, `maxValue`, `validValues`, etc.)
- `initialValue` – Value to initialise immediately

When a finite numeric `initialValue` is supplied, the helper temporarily sets the owned characteristic's current value to `null` while applying `props`, then restores it before updating the value through HAP. This prevents validation of a construction default against device-specific bounds. HAP validates the initial value against the final props, including format, bounds and enum restrictions, and change events retain the actual previous value. The previous value is also restored if applying props throws. Calls without a finite numeric initial value retain existing behavior. Shared HAP prototypes are untouched.

---

### `removeCharacteristic(service, characteristic)`

Removes the specified characteristic from a HAP service if present.  
Accepts either an existing characteristic instance or a HAP characteristic type. Returns `true` when a characteristic was removed.

---

### `addMatterCluster(clusterName, options)`

Adds or extends a cluster on `this.matterAccessory` before Matter registration and returns its configured initial state.
Repeated calls merge initial state and command handlers without duplicating the cluster.

Supported `options`:

- `initialState` – Initial cluster attributes, corresponding to `initialValue` for a HAP characteristic
- `handlers` – Matter command names mapped to their handler functions

```js
this.addMatterCluster(this.matter.clusterNames.OnOff, {
  initialState: { onOff: this.deviceData.on === true },
  handlers: {
    on: () => this.set({ on: true }),
    off: () => this.set({ on: false }),
  },
});
```

Later device state changes should be published through `this.matter.updateAccessoryState()`. Command handlers remain explicitly
named because Matter commands are not generic characteristic writes. A subclass with an exceptional live-read requirement can
provide Matter's accessory-level `getState(cluster, attribute)` callback directly on `this.matterAccessory`.

---

### `history(target, entry, options?)`

Adds a structured entry to Eve-compatible history storage.

- Automatically sets `entry.time` to the current epoch time in seconds unless it is a finite number
- Skips redundant entries unless `options.force === true`
- Uses `options.timegap` (in seconds) to suppress entries too close together
- Calls `.onHistory(target, entry, options)` and registered handlers after the history writer completes, unless it returns `false`

```js
await this.history(this.myService, {
  status: 1,
  temperature: 22.5,
}, {
  timegap: 60,
  force: false,
});
```

### `set(values, ...args)`

When queued dispatch begins, SET checks that the payload is a plain object and validates the resulting device metadata, including standalone pairing fields. Invalid input resolves to `undefined` without calling handlers.

SET snapshots values for existing, defined `deviceData` fields before calling `onSet()` and registered handlers. Handlers receive the original payload, including command-only fields. Changes to that payload during handling do not alter the snapshot. SET applies the snapshot only after every handler and nested operation succeeds. Success resolves to `undefined`. Cloning and dispatch failures reject with the original error. Handlers must throw or reject to signal a failed write.

### `get(values, ...args)`

Dispatches a request through the `GET` route to `onGet()` and registered handlers, and returns their result. `false` is a valid successful result. A handler or dispatch failure rejects with the original error.

### `remove()`

Dispatches the permanent `REMOVE` lifecycle route. Hooks run before timers, listeners, registry entries, protocol registrations, and instance references are cleaned up.

### `shutdown()`

Triggers the `.SHUTDOWN` lifecycle message.  
Used during platform shutdown to allow devices to perform cleanup.

The static `HomeKitDevice.shutdown()` broadcasts this route to every registered device; `device.shutdown()` targets one instance.

Concurrent runtime and application broadcasts await queued cleanup. Devices remain registered until their queued shutdown work settles, so a broadcast also waits for independently started instance cleanup. Repeated requests queue behind earlier work, while lifecycle state prevents duplicate hooks. External broadcasts recheck the registry for devices added while cleanup was pending. Calls from device hooks use normal lifecycle queue checks and perform one broadcast batch so they cannot wait for their own registry entry to clear.

For standalone HAP-NodeJS, a shutdown request immediately releases a pending publication wait. Device shutdown hooks still run on the lifecycle queue after setup hooks and earlier writes complete. Cancelled publication triggers unpublishing, including another cleanup attempt if publication settles late; `add()` returns `undefined` instead of reporting successful setup. This does not cancel the underlying HAP-NodeJS operation or guarantee that late publication cannot briefly advertise before cleanup.

Cancellation, late publication cleanup, and standalone REMOVE unpublish attempts execute in order. Shutdown hooks do not wait for stalled protocol teardown.

Device timers, EventEmitter listeners, and registered message listeners are cleared during shutdown. Subclasses release their own resources in shutdown hooks.

> **Note:**  
> `.REMOVE` permanently unregisters the accessory from the platform.  
> `.SHUTDOWN` is used during controlled runtime shutdown and does not imply device removal.
> Standalone HAP-NodeJS applications should still handle their own process exit policy after shutdown has completed, such as calling `process.exit()` from their signal handler when appropriate.
> Register application signal handlers before awaiting startup, and mark startup as stopping when a signal arrives. HomeKitDevice retains its own SIGINT and SIGTERM handlers for device cleanup.

### `update(deviceData, ...args)`

Applies a partial or full update to the device’s internal state.

- Validates supplied fields in queued dispatch
- Merges incoming data with existing `deviceData` and validates the complete record
- Triggers `.onUpdate(deviceData)` only if changes are detected  
  (or when `{ force: true }` is passed)
- Automatically updates shared HAP and Matter metadata
- Persists changed declared fields to bridged HAP and Matter accessory context

```js
await this.update({
  description: 'New Name',
  online: true,
});
```

---

## Messaging

Send a message to any registered device using its UUID:

```js
await HomeKitDevice.message(uuid, HomeKitDevice.SET, value);
```

Known message types route to their matching lifecycle hook, such as `SET` to `onSet(message)`. Custom types fall back to `onMessage(type, message)`.

`update()`, `set()`, and `history()` return the dispatch promise directly. Their payload validation runs inside the queued dispatcher, so wrapper calls and direct instance messages use the same rules. Invalid payloads resolve to `undefined` when dispatch reaches them; queue admission errors, such as recursive calls, can still reject first.

All externally submitted messages, including GET, TIMER, HISTORY, and custom types, execute in submission order for each device, including their hooks, state commits, and cache writes. The complete `add()` operation holds one queue slot through registration, its initial UPDATE, and publication. Each UPDATE merges against the state committed by preceding operations. A failed operation rejects its caller without blocking later work. After REMOVE or SHUTDOWN begins, subsequent external messages are ignored; REMOVE can still release protocol resources after SHUTDOWN.

Nested messages on the same device use the owning operation regardless of message type. Sibling submissions from a hook are ordered, and the owner waits for all descendant messages before releasing its queue slot, including history submitted without awaiting its promise. The HISTORY route retains entry validation, duplicate filtering, storage and `onHistory` handlers. Nested failures reject the owning operation, even when its hook did not await the child.

State and resource handlers own their unfinished commit or cleanup. A nested handler cannot claim overlapping ownership; ordinary handlers can submit state changes without message-specific queue rules. Recursive use of a message type already active on that device also rejects. A SET handler that refreshes device state must return before its UPDATE is submitted. HomeKitDevice timer invocations start independently of inherited hook contexts. Different devices have independent ordering. Internal setup dispatch and online/offline notifications execute within their enclosing queue slot. Outstanding submissions from hooks to other devices are tracked conservatively as potential waits; a submission that closes a cycle rejects instead of deadlocking the queues.

Handlers must throw or reject when their operation fails. The dispatcher logs each handler failure, continues remaining handlers and required lifecycle cleanup, and then rejects with the first handler error. Dispatch processing errors also reject. This applies to instance messages, UUID delivery, and wrappers such as `set()`, `get()`, `update()`, and `remove()`.

Callers must handle rejected promises instead of checking for `false` as a failure signal:

```js
try {
  await device.set({ on: true });
} catch (error) {
  log.warn('Device write failed: %s', String(error));
}
```

Internal timers catch and log rejections while preserving timer cleanup and repeat execution. The global shutdown broadcaster notifies devices independently and waits for all notifications to settle. A stalled device queue does not delay cleanup of other devices; logged rejections do not stop the broadcast.

> **Important:**  
> The `message` payload is not guaranteed to be an object.
>
> - UPDATE and SET require plain-object payloads; dispatch ignores invalid payloads before calling their hooks.
> - ADD and REMOVE normalise only missing or null payloads to `{}`.
> - Other messages (e.g. `ONLINE`, `OFFLINE`, custom events) may pass `undefined`, primitives, or structured objects.
>
> Handlers should not assume `message` is always an object:
>
> ```js
> async onMessage(type, message) {
>   if (type === HomeKitDevice.ONLINE) {
>     // message may be undefined
>     return;
>   }
>
>   if (type === SomeCustomEvent && typeof message === 'object' && message !== null) {
>     // safe to use message fields
>   }
> }
> ```

---

## Internal Timer System

`HomeKitDevice` provides a structured internal timer system that integrates with the lifecycle and message routing system.

Timers are identified by a string handle and may:

- Fire once after a delay
- Fire repeatedly at an interval
- Fire once after a delay and then repeat

Timers may either:
- Execute a direct callback (if provided)
- Dispatch a `HomeKitDevice.TIMER` lifecycle message (if no callback is provided)

Timer callbacks execute asynchronously. Interval ticks are skipped while the previous invocation of that timer is still running, so executions do not overlap.

All timers are automatically cleaned up during `.SHUTDOWN` after shutdown hooks complete.
Timers are device-scoped and are also released during `.REMOVE`.

### `addTimer(timerHandle, options?, callback?)`

Registers a timer and returns `true` when it exists after the call. Invalid handles or schedules return `false`. An existing timer is retained unless `reset: true` is supplied. Once REMOVE or SHUTDOWN begins, creation and reset return `false`, including calls from teardown hooks or callbacks resuming afterward.

Supported `options`:

| Option      | Description |
|------------|------------|
| `delay`     | Milliseconds before first fire (optional) |
| `interval`  | Milliseconds between repeated fires (optional) |
| `reset`     | If `true`, replaces existing timer with same handle |
| `message`   | Object payload passed to `onTimer()` or callback |

Examples:

```js
// Fire once after 60 seconds
this.addTimer('motion', { delay: 60000 });

// Repeat every 30 seconds
this.addTimer('heartbeat', { interval: 30000 });

// Fire once after 10s, then every 60s
this.addTimer('poll', { delay: 10000, interval: 60000 });

// Extend an existing cooldown timer
this.addTimer('motion', { delay: 60000, reset: true });
```

### `removeTimer(timerHandle)`

Stops and removes a timer by handle.  
Safe to call multiple times.

```js
this.removeTimer('motion');
```

### `hasTimer(timerHandle)`

Returns true if a timer with the given handle is currently registered.

```js
if (this.hasTimer('motion') === true) {
  this.log?.debug?.('Motion cooldown active');
}
```

### Other utilities

- `postSetupDetail(message, ...args)` queues a formatted setup-log entry. A final recognised log-level string selects its level.
- `HomeKitDevice.generateUUID(pluginName, api, serialNumber)` generates the deterministic device UUID and throws when its inputs or the runtime UUID API are invalid.
- `HomeKitDevice.makeValidHKName(name)` removes characters that HomeKit names do not accept and falls back to `Unknown Device` when a string becomes empty.
- `device.uuid` exposes the instance's generated UUID as a read-only getter.

---

## Lifecycle Hooks

| Method                      | Called when... |
|-----------------------------|----------------|
| `onAdd(message)`            | A `.ADD` message is received when the accessory is initialised |
| `onUpdate(deviceData)`      | A `.UPDATE` message updates the device configuration/state |
| `onRemove(message)`         | A `.REMOVE` message unregisters the device permanently |
| `onShutdown(message)`       | A `.SHUTDOWN` message is received during platform shutdown |
| `onSet(message)`            | A `.SET` lifecycle message applies new values |
| `onGet(message)`            | A `.GET` message queries current values/state |
| `onTimer(message)`          | A `.TIMER` message is dispatched by internal timers |
| `onHistory(target, entry, options)` | After a history entry is successfully logged |
| `onMessage(type, message)`  | A message not handled by known types |

---

## Lifecycle Hook Resolution

When a lifecycle message such as `.ADD`, `.UPDATE`, or `.REMOVE` is dispatched, the `HomeKitDevice` class now walks the prototype chain of the target instance to invoke all defined hook methods.

This means any `onAdd()`, `onUpdate()`, `onRemove()`, etc. methods defined in parent classes (such as base device types or mixins) will also be called, in order from the instance itself up the prototype chain.

Each hook is only invoked once per `(handler, context)` pair to avoid duplicate calls when the same function appears multiple times along the chain.

This enables shared logic across subclasses without needing to manually call `super.onUpdate()` or similar.

For example:

- If both `Base` and `Extended` define an `onUpdate()` method and `Extended` extends `Base`, both methods will be called.
- Ordering is guaranteed: subclass first, parent classes later.

---

## Static Constants

Public static configuration and message constants include:

| Constant                  | Description                                                      |
|---------------------------|------------------------------------------------------------------|
| `HomeKitDevice.ADD`       | Sent during accessory initialisation (`onAdd`)                   |
| `HomeKitDevice.UPDATE`    | Sent to apply updated device data (`onUpdate`)                   |
| `HomeKitDevice.REMOVE`    | Sent to unregister the accessory (`onRemove`)                    |
| `HomeKitDevice.SET`       | Sent to apply new values (`onSet`)                               |
| `HomeKitDevice.GET`       | Sent to query device state (`onGet`)                             |
| `HomeKitDevice.MESSAGE`   | Base message name used by the generic `onMessage` route          |
| `HomeKitDevice.HISTORY`   | Sent when a history entry is logged (`onHistory`)                |
| `HomeKitDevice.SHUTDOWN`  | Sent during controlled shutdown (`onShutdown`)                   |
| `HomeKitDevice.TIMER`     | Sent when an internal timer fires (`onTimer`)                    |
| `HomeKitDevice.ONLINE`    | Sent when device transitions to online state                     |
| `HomeKitDevice.OFFLINE`   | Sent when device transitions to offline state                    |
| `HomeKitDevice.PERSISTENCE_NAMESPACE` | Context key used for declared persisted fields (default `HomeKitDevice`) |
| `HomeKitDevice.PLUGIN_NAME` | Plugin identifier and UUID namespace supplied by the host application  |
| `HomeKitDevice.PLATFORM_NAME` | Platform identifier supplied by the host application                 |
| `HomeKitDevice.EVEHOME`    | Optional Eve-compatible history implementation                         |
| `HomeKitDevice.LOGGER`     | Shared logging implementation                                          |
| `HomeKitDevice.TYPE`       | Device family identifier                                               |
| `HomeKitDevice.VERSION`    | Base or subclass implementation version                               |
| `HomeKitDevice.HOMEBRIDGE` | Homebridge backend identifier                                          |
| `HomeKitDevice.HAP_NODEJS` | Standalone HAP-NodeJS backend identifier                               |
| `HomeKitDevice.HK_PIN_3_2_3` | RegExp for PIN format `xxx-xx-xxx`                            |
| `HomeKitDevice.HK_PIN_4_4`   | RegExp for PIN format `xxxx-xxxx`                             |
| `HomeKitDevice.MAC_ADDR`     | RegExp for HomeKit username format `XX:XX:XX:XX:XX:XX`        |

---

## Versioning

Each subclass may define a static `VERSION` string for visibility in logs:

```js
static VERSION = '2026.10.26';
```

---

## Tests

Run the module suite with Node.js's built-in test runner; no test dependencies need to be installed:

```sh
node --test HomeKitDevice.test.js
```

To measure coverage:

```sh
node --experimental-test-coverage --test HomeKitDevice.test.js
```

The suite exercises every public method, including messaging, lifecycle ordering, persistence, HAP helpers, Matter clusters, timers, setup logging, names, and Eve history. Tests use isolated runtime mocks; they do not start live Homebridge, HAP, or Matter servers. Public-method coverage does not imply every internal branch is covered. Consumer-specific Nest tests live in the consuming project.
