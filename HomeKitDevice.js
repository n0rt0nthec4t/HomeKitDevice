// Base Class: HomeKitDevice
//
// Shared base class for HAP and Matter devices across multiple projects.
// Supports the Homebridge runtime (optional HAP and Matter) and the direct
// HAP-NodeJS runtime.
//
// Provides a unified abstraction layer that standardises accessory creation,
// lifecycle handling, message routing, timer management, and optional
// EveHome history support across all device types.
//
// Responsibilities:
// - Manage HAP and Matter representation creation and removal
// - Provide unified message routing for device lifecycle and custom events
// - Maintain internal device registry -> cross device messaging
// - Standardise HAP service/characteristic and Matter cluster helper methods
// - Integrate optional EveHome compatible history support
// - Provide internal timer management for device instances
//
// Lifecycle Hooks (optional in subclasses):
// - onAdd(message, ...args)       -> called when HomeKitDevice.ADD is received
// - onSet(message, ...args)       -> called when HomeKitDevice.SET is received
// - onUpdate(deviceData, ...args) -> called when HomeKitDevice.UPDATE is received
// - onRemove(message, ...args)    -> called when HomeKitDevice.REMOVE is received
// - onShutdown(message, ...args)  -> called when HomeKitDevice.SHUTDOWN is received
// - onTimer(message, ...args)     -> called when HomeKitDevice.TIMER is received
// - onGet(message, ...args)       -> called when HomeKitDevice.GET is received
// - onHistory(target, entry, options)
//                                  -> called after history processing
// - onMessage(type, message, ...args)
//                                  -> fallback for unhandled or custom message types
//
// Messaging Model:
// - device.message(type, message, ...args)
//     -> routes a message to this device instance
// - HomeKitDevice.message(uuid, type, message, ...args)
//     -> routes a message to another registered device instance
// - Internal lifecycle events and custom interactions use the same message system
//
// Key Features:
// - addService() / addCharacteristic() / addMatterCluster()
//     -> simplified HAP and Matter setup helpers
// - addTimer() / removeTimer() / hasTimer()
//     -> per-device timer management
// - history()
//     -> EveHome-compatible history logging and hook dispatch
// - Static device registry
//     -> enables global device message routing
//
// Architecture:
// - Designed to be extended per device type (e.g. Camera, Thermostat, Valve)
// - Operates as the abstraction layer between raw device data and HAP/Matter representations
// - Can run under Homebridge or standalone HAP-NodeJS environments
//
// Example:
//
// class MyDevice extends HomeKitDevice {
//   async onAdd() {
//     if (this.accessory !== undefined) {
//       this.addService(this.hap.Service.Switch, this.deviceData.description);
//     }
//
//     if (this.matterAccessory !== undefined) {
//       this.addMatterCluster(this.matter.clusterNames.OnOff, {
//         initialState: { onOff: this.deviceData.on === true },
//         handlers: {
//           on: () => this.set({ on: true }),
//           off: () => this.set({ on: false }),
//         },
//       });
//     }
//   }
//
//   async onUpdate(deviceData) {
//     if (this.matterAccessory !== undefined) {
//       await this.matter.updateAccessoryState(
//         this.uuid,
//         this.matter.clusterNames.OnOff,
//         { onOff: deviceData.on === true },
//       );
//     }
//   }
// }
//
// HomeKitDevice.LOGGER = log;
// let device = new MyDevice(cachedAccessory, api, deviceData);
// await device.add({
//   hapAccessoryName: 'My Device',
//   hapCategory: api.hap.Categories.SWITCH,
//   matterDeviceType: api.matter?.deviceTypes.OnOffSwitch,
// });
//
// Notes:
// - Designed for subclassing only
// - Supports optional HAP and Matter representations under Homebridge, and HAP under HAP-NodeJS
// - Homebridge platform shutdown and process exit cleanup are handled centrally
// - Bridged HAP cache changes and Matter metadata/context changes are persisted through their respective APIs
//
// Mark Hulskamp
'use strict';

// Define nodejs module requirements
import EventEmitter from 'node:events';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setInterval, setTimeout, clearInterval, clearTimeout } from 'node:timers';
import { isDeepStrictEqual } from 'node:util';
import process from 'node:process';

// Define constants
const SERVICE_OPTIONS = Symbol('serviceOptions'); // Temporary service setup options owned by HomeKitDevice
const LOG_LEVELS = {
  INFO: 'info',
  SUCCESS: 'success',
  WARN: 'warn',
  ERROR: 'error',
  DEBUG: 'debug',
};

/**
 * Core identity and metadata shared by HAP and Matter representations.
 * Device subclasses may add their own fields to this object.
 *
 * @typedef {object} HomeKitDeviceData
 * @property {string} serialNumber Stable device serial number.
 * @property {string} softwareVersion Device firmware or software version.
 * @property {string} description User-visible device name.
 * @property {string} manufacturer Device manufacturer.
 * @property {string} model Device model.
 * @property {string} [hkUsername] MAC-style HAP username required by standalone HAP-NodeJS.
 * @property {string} [hkPairingCode] HAP setup code required by standalone HAP-NodeJS.
 * @property {boolean} [online] Current device reachability state.
 * @property {boolean} [eveHistory] Whether configured HAP services should be linked to Eve history.
 */

/**
 * Options controlling which protocol representations are created by {@link HomeKitDevice#add}.
 *
 * @typedef {object} HomeKitDeviceAddOptions
 * @property {string|null} [hapAccessoryName] HAP name, or `null` to suppress creation of a new HAP accessory.
 * @property {number} [hapCategory] HAP accessory category; required by standalone HAP-NodeJS.
 * @property {boolean} [externalPublish=false] Whether Homebridge should publish the HAP accessory outside its bridge.
 * @property {object} [matterDeviceType] Homebridge Matter device type descriptor.
 * @property {boolean} [enableHistory=false] Whether to create Eve-compatible history for the HAP representation.
 */

/**
 * Options for an Eve-compatible history entry.
 *
 * @typedef {object} HomeKitHistoryOptions
 * @property {boolean} [force=false] Store the entry even when its values match the latest entry.
 * @property {number} [timegap] Minimum interval in seconds delegated to the history service.
 */

/**
 * Options for a named device timer.
 *
 * @typedef {object} HomeKitTimerOptions
 * @property {number} [delay] Milliseconds before the first invocation.
 * @property {number} [interval] Milliseconds between repeated invocations.
 * @property {boolean} [reset=false] Replace an existing timer with the same handle.
 * @property {Object<string, *>} [message] Payload supplied to the callback or `onTimer` hook.
 */

/**
 * Called when a named device timer fires.
 *
 * @callback HomeKitTimerCallback
 * @param {string} timerHandle Name of the timer that fired.
 * @param {Object<string, *>} message Timer payload.
 * @returns {*|Promise<*>} Optional callback result; timer execution does not consume it.
 */

/**
 * Definition of a custom HAP service type registered on the current runtime.
 *
 * @typedef {object} HomeKitCustomService
 * @property {string} name Type name; removing whitespace gives its Service registry key.
 * @property {string} uuid Permanent HAP UUID for the service type.
 * @property {Function[]} [required] Registered characteristic types added to new service instances.
 * @property {Function[]} [optional] Registered characteristic types advertised as optional on new instances.
 */

/**
 * Options applied to a resolved HAP service.
 *
 * @typedef {object} HomeKitServiceOptions
 * @property {boolean} [primary] Set or clear the primary flag; omission preserves the current flag.
 * @property {boolean} [hidden] Set or clear the hidden flag; omission preserves the current flag.
 * @property {Object<string, *>} [history] HomeKitHistory options linked after onAdd completes.
 */

/**
 * Definition of a custom HAP characteristic type registered on the current runtime.
 *
 * @typedef {object} HomeKitCustomCharacteristic
 * @property {string} name Display name; removing whitespace gives its Characteristic registry key.
 * @property {string} uuid Permanent HAP UUID for the type.
 * @property {Object<string, *>} props Default HAP properties, including format and permissions.
 * @property {Object<string, *>} [values] Static named values; existing constructor properties cannot be overwritten.
 */

/**
 * Options applied while resolving a HAP characteristic.
 *
 * @typedef {object} HomeKitCharacteristicOptions
 * @property {Object<string, *>} [props] HAP characteristic constraints and metadata.
 * @property {Function} [onSet] Handler invoked for a HomeKit write; ordinary failures become HAP communication errors.
 * @property {Function} [onGet] Handler invoked for a HomeKit read; ordinary failures become HAP communication errors.
 * @property {*} [initialValue] Value applied through the service without invoking `onSet`.
 *   For finite numeric values, current-value validation is deferred until final props are installed.
 */

/**
 * Declarative state and command handlers for a Matter cluster.
 *
 * @typedef {object} HomeKitMatterClusterOptions
 * @property {Object<string, *>} [initialState] Initial cluster attribute values.
 * @property {Object<string, Function>} [handlers] Command names mapped to their handlers; ordinary failures become Matter Failure errors.
 */

/**
 * Base abstraction for devices exposed through HAP and/or Matter.
 *
 * HomeKitDevice owns device identity, persistence, protocol representation
 * lifecycle, message routing, history integration, and timer management.
 * Device-specific implementations extend this class and implement the
 * appropriate lifecycle hooks.
 *
 * @extends EventEmitter
 */
export default class HomeKitDevice extends EventEmitter {
  // Device messages below use matching on<Type>() hooks.
  static ADD = 'HomeKitDevice.onAdd';
  static UPDATE = 'HomeKitDevice.onUpdate';
  static REMOVE = 'HomeKitDevice.onRemove';
  static HISTORY = 'HomeKitDevice.onHistory';
  static SET = 'HomeKitDevice.onSet';
  static GET = 'HomeKitDevice.onGet';
  static MESSAGE = 'HomeKitDevice.onMessage';
  static SHUTDOWN = 'HomeKitDevice.onShutdown';
  static TIMER = 'HomeKitDevice.onTimer';

  // Device messages below use registered handlers or fall back to onMessage().
  static ONLINE = 'HomeKitDevice.online';
  static OFFLINE = 'HomeKitDevice.offline';

  // HomeKit pin format and MAC address regex patterns
  static HK_PIN_3_2_3 = /^\d{3}-\d{2}-\d{3}$/;
  static HK_PIN_4_4 = /^\d{4}-\d{4}$/;
  static MAC_ADDR = /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/;

  // Override this in the class which extends
  static PLUGIN_NAME = undefined; // Homebridge plugin name
  static PLATFORM_NAME = undefined; // Homebridge platform name
  static EVEHOME = undefined; // HomeKitHistory object
  static LOGGER = undefined; // Logging object
  static TYPE = 'base'; // String naming type of device
  static VERSION = '2026.12.27'; // Code version

  // Persistent context namespace for this class. Subclasses may override to isolate their own context.
  static PERSISTENCE_NAMESPACE = 'HomeKitDevice';

  // Backend types
  static HOMEBRIDGE = 'homebridge';
  static HAP_NODEJS = 'hap-nodejs';

  // Global internal device and listener registry
  static #listeners = new Map(); // UUID -> message type -> ordered handler/context pairs
  static #deviceRegistry = new Map();
  static #shutdownRegistered = new WeakSet();
  static #lifecycleContext = new AsyncLocalStorage(); // Track active device dispatches without retaining per-device storage instances

  deviceData = {}; // The devices data we store
  historyService = undefined; // HomeKit history service
  accessory = undefined; // Standalone or Homebridge HAP accessory for this device
  matterAccessory = undefined; // Homebridge Matter accessory for this device
  hap = undefined; // HomeKit Accessory Protocol (HAP) API stub
  matter = undefined; // Homebridge Matter API stub when enabled for this bridge
  log = undefined; // Logging function object
  backend = undefined; // Runtime backend type

  // Internal data only for this class
  #uuid = undefined; // UUID for this instance
  #platform = undefined; // Homebridge platform API
  #persistedFields = []; // deviceData fields restored from accessory context
  #postSetupDetails = []; // Use for extra output details once a device has been setup
  #timers = new Map(); // Internal timers for this device
  #lifecycleTail = Promise.resolve(); // Settled tail keeps failures from blocking later work
  #lifecycleState = undefined; // Last teardown message; REMOVE can still release resources after SHUTDOWN
  #waiting = undefined; // Cross-device dependencies of the current queue slot, allocated on first use
  #shutdownAbort = undefined; // Per-device shutdown intent; hooks still run on the lifecycle queue
  #unpublishTail = undefined; // Cancellation, late publication, and REMOVE share protocol teardown ordering

  /**
   * Create a HomeKit device instance.
   *
   * @param {object|object[]|undefined} accessory Restored Homebridge accessory representation or representations.
   * @param {object|undefined} api Homebridge API or HAP-NodeJS API.
   * @param {HomeKitDeviceData} deviceData Initial device data.
   * @param {string[]} persistedFields Device data fields persisted in accessory context.
   * @throws {TypeError} When device data or persisted fields fail validation.
   * @throws {Error} When another instance is already registered with the generated UUID.
   */
  constructor(accessory = undefined, api = undefined, deviceData = {}, persistedFields = []) {
    super(); // Setup event emitter for our class ONLY

    // Build logger from configured backend using only functions that exist.
    let logger = {};
    Object.values(LOG_LEVELS).forEach((level) => {
      if (typeof HomeKitDevice.LOGGER?.[level] === 'function') {
        logger[level] = HomeKitDevice.LOGGER[level].bind(HomeKitDevice.LOGGER);
      }
    });
    if (Object.keys(logger).length !== 0) {
      this.log = logger;
    }

    // Determine runtime environment (Homebridge vs HAP-NodeJS)
    if (typeof api?.hap === 'object' && isNaN(api?.version) === false && typeof api?.HAPLibraryVersion === 'undefined') {
      // HAP is enabled by default on Homebridge versions without the explicit
      // enablement API. Once available, a false result suppresses this bridge's
      // HAP representation in the same way Matter is suppressed below.
      this.hap = api?.isHapEnabled?.() !== false ? api.hap : undefined;
      this.matter =
        api?.isMatterEnabled?.() === true && typeof api?.matter === 'object' && api.matter !== null
          ? api.matter
          : undefined;
      this.#platform = api;
      this.backend = HomeKitDevice.HOMEBRIDGE;
    }

    if (typeof api?.hap === 'undefined' && isNaN(api?.version) === true && typeof api?.HAPLibraryVersion === 'function') {
      this.hap = api;
      this.backend = HomeKitDevice.HAP_NODEJS;
      this.#shutdownAbort = new AbortController();
    }

    // Register once per runtime emitter without retaining discarded APIs.
    // Runtime and application callers use the same queued shutdown route.
    const shutdown = () => HomeKitDevice.shutdown();

    if (
      this.backend === HomeKitDevice.HOMEBRIDGE &&
      typeof this.#platform?.on === 'function' &&
      HomeKitDevice.#shutdownRegistered.has(this.#platform) === false
    ) {
      HomeKitDevice.#shutdownRegistered.add(this.#platform);
      this.#platform.on('shutdown', shutdown);
    }

    if (
      this.backend === HomeKitDevice.HAP_NODEJS &&
      HomeKitDevice.#shutdownRegistered.has(process) === false
    ) {
      HomeKitDevice.#shutdownRegistered.add(process);
      ['SIGINT', 'SIGTERM'].forEach((signal) => process.on(signal, shutdown));
    }

    // Validate the data passed in to the constructor to ensure we have the minimum required data to create a HomeKit accessory
    if (this.#validDeviceData(deviceData, true) === false) {
      throw new TypeError('Invalid device data supplied to HomeKitDevice');
    }
    if (
      Array.isArray(persistedFields) === false ||
      persistedFields.some((field) => typeof field !== 'string' || field === '') ||
      new Set(persistedFields).size !== persistedFields.length
    ) {
      throw new TypeError('Invalid persisted device data fields supplied to HomeKitDevice');
    }

    // Store independent copies of the initial device data and persisted field list
    // so later caller mutations cannot change this instance's data or persistence rules.
    this.deviceData = structuredClone(deviceData);
    this.#persistedFields = [...persistedFields];

    // This UUID is the persistent internal identity shared by the device's HAP
    // and Matter representations, so generation must succeed before registration.
    this.#uuid = HomeKitDevice.generateUUID(HomeKitDevice.PLUGIN_NAME, api, this.deviceData.serialNumber);

    // One registered instance owns this UUID's routing and protocol lifecycle.
    if (HomeKitDevice.#deviceRegistry.has(this.#uuid) === true) {
      throw new Error('Device UUID is already registered: ' + this.#uuid);
    }
    HomeKitDevice.#deviceRegistry.set(this.#uuid, this);

    // See if we were passed an existing accessory object or array of accessory objects.
    // Homebridge restores HAP and Matter accessories through separate callbacks, but
    // callers can combine those cached objects in the existing constructor argument.
    if (typeof accessory === 'object' && accessory !== null && this.backend === HomeKitDevice.HOMEBRIDGE) {
      // HAP and Matter cache objects have no shared base type, so identify them
      // by the capabilities Homebridge exposes on each representation.
      (Array.isArray(accessory) === true ? accessory : [accessory]).forEach((cachedAccessory) => {
        if (cachedAccessory?.UUID === this.#uuid) {
          if (this.hap !== undefined && typeof cachedAccessory?.getService === 'function') {
            this.accessory ??= cachedAccessory;
          } else if (
            this.matter !== undefined &&
            typeof cachedAccessory?.getService !== 'function' &&
            cachedAccessory?.deviceType !== undefined
          ) {
            this.matterAccessory ??= cachedAccessory;
          }
        }
      });

      // Initial deviceData is authoritative. Fill only absent declared fields,
      // preferring the established HAP cache before the Matter cache.
      let cachedDeviceData = [
        this.accessory?.context?.[this.constructor.PERSISTENCE_NAMESPACE],
        this.matterAccessory?.context?.[this.constructor.PERSISTENCE_NAMESPACE],
      ];
      this.#persistedFields.forEach((field) => {
        if (Object.hasOwn(this.deviceData, field) === false) {
          let source = cachedDeviceData.find(
            (data) =>
              typeof data === 'object' &&
              data !== null &&
              Array.isArray(data) === false &&
              Object.hasOwn(data, field) &&
              typeof data[field] !== 'undefined',
          );
          if (source !== undefined) {
            this.deviceData[field] = structuredClone(source[field]);
          }
        }
      });
    }
  }

  /**
   * Create, configure, and register the requested HAP and Matter representations.
   *
   * The subclass `onAdd` hook runs after base descriptors exist and before
   * Matter registration or independent HAP publication.
   *
   * @param {HomeKitDeviceAddOptions} [options={}] Representation and publication options.
   * @returns {Promise<boolean|undefined>} `true` when at least one representation is available,
   * `false` for a completed setup failure, or `undefined` when validation rejects setup,
   * the device has been torn down, or standalone publication is cancelled by shutdown.
   * @throws {*} When dispatch rejects or submission would create a lifecycle wait cycle.
   */
  add(options = {}) {
    // Hold one queue slot through descriptor creation, hooks, registration,
    // the initial update and publication so teardown cannot overtake setup.
    return this.#queueMessage(HomeKitDevice.ADD, async () => {
      // Setup owns registration and publication until the entire operation finishes.
      let context = HomeKitDevice.#lifecycleContext.getStore();
      if (context.stateOwner?.active === true && context.stateOwner !== context) {
        throw new Error('Reentrant lifecycle message "' + HomeKitDevice.ADD + '" on the same device');
      }
      context.stateOwner = context;
      let signal = this.#shutdownAbort?.signal;
      if (this.#lifecycleState !== undefined || signal?.aborted === true) {
        return;
      }
      if (options === null || typeof options !== 'object' || options.constructor !== Object) {
        return;
      }

      if (
        this.backend === undefined ||
        typeof HomeKitDevice.PLUGIN_NAME !== 'string' || // Plugin name must be defined
        HomeKitDevice.PLUGIN_NAME === '' ||
        typeof HomeKitDevice.PLATFORM_NAME !== 'string' || // Platform name must be defined
        HomeKitDevice.PLATFORM_NAME === '' ||
        (options?.enableHistory !== undefined && typeof options?.enableHistory !== 'boolean') || // History flag must be boolean
        (options?.externalPublish !== undefined && typeof options?.externalPublish !== 'boolean') ||
        this.#validDeviceData(this.deviceData, true) === false // Device data failed validation (core + pairing if required)
      ) {
        return;
      }

      if (
        this.backend === HomeKitDevice.HAP_NODEJS &&
        (typeof options?.hapAccessoryName !== 'string' ||
          options.hapAccessoryName === '' ||
          typeof this.hap.Categories[options?.hapCategory] === 'undefined')
      ) {
        return;
      }

      // Copy only declared fields into the library owned context namespace.
      // Each representation receives its own data so neither shares mutable state.
      const persistedData = Object.fromEntries(
        this.#persistedFields
          .filter((field) => Object.hasOwn(this.deviceData, field))
          .map((field) => [field, this.deviceData[field]]),
      );

      // Homebridge needs at least one restored or creatable representation.
      if (
        this.backend === HomeKitDevice.HOMEBRIDGE &&
        this.accessory === undefined &&
        (this.hap === undefined ||
          options?.hapAccessoryName === null ||
          typeof this.#platform?.platformAccessory !== 'function' ||
          (options?.externalPublish === true
            ? typeof this.#platform?.publishExternalAccessories !== 'function'
            : typeof this.#platform?.registerPlatformAccessories !== 'function')) &&
        this.matterAccessory === undefined &&
        (this.matter === undefined ||
          typeof this.matter?.registerPlatformAccessories !== 'function' ||
          typeof options?.matterDeviceType !== 'object' ||
          options.matterDeviceType === null)
      ) {
        return;
      }

      // Validation above is silent. Once setup begins, report its outcome in
      // one place; undefined distinguishes shutdown cancellation from failure.
      let setupResult = false;
      try {
        if (this.accessory === undefined && this.backend === HomeKitDevice.HAP_NODEJS) {
          // Standalone HAP-NodeJS publishes its own Accessory instance.
          this.accessory = new this.hap.Accessory(options.hapAccessoryName, this.#uuid);
          this.accessory.username = this.deviceData.hkUsername;
          this.accessory.pincode = this.deviceData.hkPairingCode;
          this.accessory.category = options.hapCategory;
        }

        if (
          this.accessory === undefined &&
          this.backend === HomeKitDevice.HOMEBRIDGE &&
          this.hap !== undefined &&
          options?.hapAccessoryName !== null &&
          typeof this.#platform?.platformAccessory === 'function' &&
          (options?.externalPublish === true
            ? typeof this.#platform?.publishExternalAccessories === 'function'
            : typeof this.#platform?.registerPlatformAccessories === 'function')
        ) {
          // External accessories are configured by onAdd() before publication.
          // Bridged accessories retain the existing registration before onAdd flow.
          this.accessory = new this.#platform.platformAccessory(this.deviceData.description, this.#uuid, options?.hapCategory);
          if (Object.keys(persistedData).length !== 0) {
            this.accessory.context ??= {};
            this.accessory.context[this.constructor.PERSISTENCE_NAMESPACE] = structuredClone(persistedData);
          }
          if (options?.externalPublish !== true) {
            try {
              this.#platform.registerPlatformAccessories(HomeKitDevice.PLUGIN_NAME, HomeKitDevice.PLATFORM_NAME, [this.accessory]);
            } catch (error) {
              this.accessory = undefined;
              this.postSetupDetail('HomeKit registration failed: %s', String(error?.message || error), LOG_LEVELS.WARN);
            }
          }
        }

        // AccessoryInformation and EveHome are HAP-only concerns. Matter metadata
        // lives directly on the MatterAccessory descriptor and has no HAP service.
        if (this.accessory !== undefined) {
          let informationService = this.accessory.getService?.(this.hap.Service.AccessoryInformation);
          if (informationService === undefined) {
            this.postSetupDetail('AccessoryInformation service is missing', LOG_LEVELS.WARN);
            this.accessory = undefined;
            this.historyService = undefined;
          } else {
            informationService.updateCharacteristic(this.hap.Characteristic.Manufacturer, this.deviceData.manufacturer);
            informationService.updateCharacteristic(this.hap.Characteristic.Model, this.deviceData.model);
            informationService.updateCharacteristic(this.hap.Characteristic.SerialNumber, this.deviceData.serialNumber);
            informationService.updateCharacteristic(this.hap.Characteristic.FirmwareRevision, this.deviceData.softwareVersion);
            informationService.updateCharacteristic(this.hap.Characteristic.Name, this.deviceData.description);

            if (typeof HomeKitDevice?.EVEHOME === 'function' && this.historyService === undefined && options?.enableHistory === true) {
              this.historyService = new HomeKitDevice.EVEHOME(this.accessory, this.hap, this.log, {});
            }
          }
        }

        if (
          this.matterAccessory === undefined &&
          this.backend === HomeKitDevice.HOMEBRIDGE &&
          this.matter !== undefined &&
          typeof options?.matterDeviceType === 'object' &&
          options.matterDeviceType !== null
        ) {
          // Create the minimum Matter representation before onAdd(), matching the
          // HAP lifecycle. The subclass adds clusters, handlers, parts, and state.
          this.matterAccessory = {
            UUID: this.#uuid,
            displayName: this.deviceData.description,
            deviceType: options.matterDeviceType,
            manufacturer: this.deviceData.manufacturer,
            model: this.deviceData.model,
            serialNumber: this.deviceData.serialNumber,
            firmwareRevision: this.deviceData.softwareVersion,
            context:
              Object.keys(persistedData).length === 0
                ? {}
                : { [this.constructor.PERSISTENCE_NAMESPACE]: structuredClone(persistedData) },
          };
        }

        // Lifecycle setup requires at least one usable protocol representation.
        // Do not call onAdd() when creation, restoration, or HAP validation left
        // the device without either representation.
        if (this.accessory === undefined && this.matterAccessory === undefined) {
          return false;
        }

        // Internal setup dispatches already own the queue slot and must not re-enqueue.
        await this.#dispatchMessage(HomeKitDevice.ADD);
        if (this.accessory?._associatedPlatform !== undefined) {
          await this.#platform?.updatePlatformAccessories?.([this.accessory]);
        }

        // Register Matter only after onAdd() has completed the descriptor with its
        // clusters, handlers, parts, and initial state.
        if (typeof this.matterAccessory === 'object' && this.matterAccessory !== null) {
          if (
            this.backend === HomeKitDevice.HOMEBRIDGE &&
            typeof this.matter?.registerPlatformAccessories === 'function' &&
            this.matterAccessory.UUID === this.#uuid
          ) {
            try {
              await this.matter.registerPlatformAccessories(HomeKitDevice.PLUGIN_NAME, HomeKitDevice.PLATFORM_NAME, [this.matterAccessory]);
            } catch (error) {
              this.matterAccessory = undefined;
              this.postSetupDetail('Matter registration failed: %s', String(error?.message || error), LOG_LEVELS.WARN);
            }
          } else {
            this.matterAccessory = undefined;
            this.postSetupDetail('Matter registration unavailable', LOG_LEVELS.WARN);
          }
        }

        if (this.accessory === undefined && this.matterAccessory === undefined) {
          return false;
        }

        if (this.historyService?.EveHome !== undefined) {
          this.postSetupDetail('EveHome support as "%s"', this.historyService.EveHome.evetype);
        }

        // A rejected initial update stops independent publication and retains
        // cached representations; permanent removal belongs to remove().
        await this.#dispatchMessage(HomeKitDevice.UPDATE, {}, { force: true });

        // Publish HAP accessories that advertise independently, now that onAdd()
        // and the forced initial update have configured their services and state.
        // Homebridge publishes requested external accessories through its platform
        // API, while standalone HAP-NodeJS accessories publish themselves directly.
        if (signal?.aborted === true) {
          setupResult = undefined;
          return;
        }
        if (
          this.accessory !== undefined &&
          ((options?.externalPublish === true &&
            this.backend === HomeKitDevice.HOMEBRIDGE &&
            this.accessory?._associatedPlatform === undefined) ||
            this.backend === HomeKitDevice.HAP_NODEJS)
        ) {
          let accessory = this.accessory;
          let cancelPublication = undefined;
          try {
            if (this.backend === HomeKitDevice.HOMEBRIDGE) {
              this.#platform.publishExternalAccessories(HomeKitDevice.PLUGIN_NAME, [this.accessory]);
            } else {
              let log = this.log;
              let cancelled = new Promise((resolve) => {
                cancelPublication = resolve;
                signal.addEventListener('abort', cancelPublication, { once: true });
              });
              // Normalise synchronous throws and stop publication if shutdown
              // arrives before the publisher starts in the next microtask.
              let publishing = Promise.resolve().then(() => {
                if (signal.aborted === false) {
                  return accessory.publish({
                    username: accessory.username,
                    pincode: accessory.pincode,
                    category: accessory.category,
                  });
                }
              });
              let result = await Promise.race([Promise.allSettled([publishing]), cancelled]);
              if (signal.aborted === true) {
                // Cancellation takes precedence over a concurrent rejection.
                // Keep captured references for cleanup after REMOVE clears them.
                void this.#unpublish(accessory, log);
                void publishing.catch((error) => {
                  log?.warn?.('Cancelled HAP publication failed for "%s": %s',
                    accessory.displayName, String(error?.stack || error));
                }).then(() => this.#unpublish(accessory, log));
                setupResult = undefined;
                return;
              }
              if (result[0].status === 'rejected') {
                throw result[0].reason;
              }

              this.postSetupDetail('Advertising as "%s"', this.accessory.displayName);
              this.postSetupDetail('Pairing code is "%s"', this.accessory.pincode);
            }
          } catch (error) {
            this.accessory = undefined;
            this.historyService = undefined;
            this.postSetupDetail(
              'Failed to advertise "%s": %s', accessory.displayName, String(error?.message || error), LOG_LEVELS.WARN,
            );
            if (this.matterAccessory === undefined) {
              return false;
            }
          } finally {
            signal?.removeEventListener('abort', cancelPublication);
          }
        }

        setupResult = this.accessory !== undefined || this.matterAccessory !== undefined;
        return setupResult;
      } catch (error) {
        this.postSetupDetail('%s', String(error?.message || error), LOG_LEVELS.WARN);
        throw error;
      } finally {
        if (setupResult !== undefined) {
          if (setupResult === true) {
            this?.log?.success?.(
              ...(typeof options?.hapAccessoryName === 'string' && options.hapAccessoryName !== ''
                ? ['Setup %s as "%s"', options.hapAccessoryName, this.deviceData.description]
                : ['Setup "%s"', this.deviceData.description]),
            );
          } else {
            this?.log?.error?.(
              ...(typeof options?.hapAccessoryName === 'string' && options.hapAccessoryName !== ''
                ? ['Setup failed for "%s"', options.hapAccessoryName]
                : ['Setup failed for "%s"', this.deviceData.description]),
            );
          }
          // Assemble the summary in display order without rearranging the
          // queued subclass details. All entries use the same formatter below.
          let details = [];
          if (setupResult === true) {
            details.push({
              level: LOG_LEVELS.DEBUG,
              message: this.backend === HomeKitDevice.HOMEBRIDGE ? 'Homebridge backend' : 'HAP-NodeJS library',
            }, {
              level: LOG_LEVELS.DEBUG,
              message: 'Serial number "%s"',
              args: [this.deviceData.serialNumber],
            }, {
              level: LOG_LEVELS.DEBUG,
              message: 'Software version "%s"',
              args: [this.deviceData.softwareVersion],
            });
            if (this.accessory !== undefined) {
              details.push({ level: LOG_LEVELS.DEBUG, message: 'Using HomeKit' });
            }
            if (this.matterAccessory !== undefined) {
              let typeName = this.matterAccessory.deviceType?.name;
              details.push({
                level: LOG_LEVELS.DEBUG,
                message: typeof typeName === 'string' && typeName !== '' ? 'Using Matter as "%s"' : 'Using Matter',
                args: typeof typeName === 'string' && typeName !== ''
                  ? [typeName.replace(/([a-z0-9])([A-Z])/g, '$1 $2')] : undefined,
              });
            }
          }
          details.push(...this.#postSetupDetails);
          for (let entry of details) {
            // Failed setup must not print queued details that imply success.
            if (setupResult === true || entry.level === LOG_LEVELS.WARN || entry.level === LOG_LEVELS.ERROR) {
              let detailLevel = typeof this.log?.[entry.level] === 'function' ? entry.level : LOG_LEVELS.INFO;
              this.log?.[detailLevel]?.('  += ' + entry.message, ...(entry.args ?? []));
            }
          }
        }
        this.#postSetupDetails = [];
      }
    });
  }

  /**
   * Serialise standalone cleanup even when publication settles after REMOVE clears the device.
   *
   * @param {object} accessory Standalone accessory captured before teardown.
   * @param {object|undefined} log Logger captured with the accessory.
   * @returns {Promise<void>} Resolves after this cleanup attempt.
   */
  #unpublish(accessory, log) {
    this.#unpublishTail = Promise.resolve(this.#unpublishTail).then(() => accessory.unpublish()).catch((error) => {
      log?.warn?.('Failed to unpublish HAP-NodeJS accessory "%s": %s', accessory.displayName, String(error?.stack || error));
    });
    return this.#unpublishTail;
  }

  /**
   * Permanently remove this device and release its protocol registrations and resources.
   *
   * @returns {Promise<void>}
   * @throws {*} When a REMOVE handler throws or rejects; lifecycle cleanup still completes.
   */
  remove() {
    // Trigger registered handlers (onRemove + listeners)
    return this.message(HomeKitDevice.REMOVE);
  }

  /**
   * Broadcast the shutdown lifecycle event to every registered device.
   * Devices remain registered until their queued shutdown cleanup settles.
   *
   * @returns {Promise<void>}
   */
  static async shutdown() {
    let context = HomeKitDevice.#lifecycleContext.getStore();
    while (context !== undefined && context.active !== true) {
      context = context.parent;
    }
    // Independent queues clean up concurrently; repeat to include new devices.
    // A hook broadcasts once so it cannot wait for its own registry entry to clear.
    do {
      await Promise.allSettled(Array.from(HomeKitDevice.#deviceRegistry.values(), async (device) => device.shutdown()));
    } while (context === undefined && HomeKitDevice.#deviceRegistry.size > 0);
  }

  /**
   * Notify this device of shutdown and release its timers and listeners.
   * Standalone publication cancellation is immediate; device hooks remain queued.
   *
   * @returns {Promise<void>}
   * @throws {*} When a SHUTDOWN handler throws or rejects; lifecycle cleanup still completes.
   */
  shutdown() {
    // Trigger registered handlers (onShutdown + listeners)
    return this.message(HomeKitDevice.SHUTDOWN);
  }

  /**
   * Merge validated device data, synchronise shared metadata, and dispatch `onUpdate` when changed.
   *
   * @param {Partial<HomeKitDeviceData>} deviceData Partial or complete device data.
   * @param {...*} args Additional values forwarded to update hooks and registered handlers.
   * @returns {Promise<void>}
   * @throws {*} When message dispatch throws or a handler rejects.
   */
  update(deviceData, ...args) {
    // Trigger registered handlers (onUpdate + listeners)
    return this.message(HomeKitDevice.UPDATE, deviceData, ...args);
  }

  /**
   * Store an Eve-compatible history entry and notify hooks after the service accepts it.
   *
   * An `entry.time` that is not a finite number is replaced with the current epoch time in seconds.
   *
   * @param {object} target HAP service associated with the history entry; it must expose a UUID.
   * @param {Object<string, *>} entry History values to store.
   * @param {HomeKitHistoryOptions} [options={}] Duplicate and time-gap controls.
   * @returns {Promise<void>}
   * @throws {*} When history processing or a handler throws or rejects.
   */
  history(target, entry, options = {}) {
    // Trigger registered handlers (onHistory + listeners)
    return this.message(HomeKitDevice.HISTORY, target, entry, options);
  }

  /**
   * Dispatch a plain-object write request through the `SET` lifecycle route.
   *
   * @param {Object<string, *>} values Values requested by the caller.
   * @param {...*} args Additional values forwarded to set hooks and registered handlers.
   * @returns {Promise<void>} Resolves after SET dispatch; invalid payloads are ignored.
   * @throws {*} When a SET handler or message dispatch throws or rejects.
   */
  set(values, ...args) {
    // Trigger registered handlers (onSet + listeners)
    return this.message(HomeKitDevice.SET, values, ...args);
  }

  /**
   * Dispatch a read request through the `GET` lifecycle route.
   *
   * @param {*} values Query supplied to get hooks and registered handlers.
   * @param {...*} args Additional values forwarded with the query.
   * @returns {Promise<*>} Hook result, merged object results, or `undefined`; `false` is a valid result.
   * @throws {*} When a GET handler or message dispatch throws or rejects.
   */
  get(values, ...args) {
    // Trigger registered handlers (onGet + listeners)
    return this.message(HomeKitDevice.GET, values, ...args);
  }

  /**
   * Register a handler for a device message type or deliver a message by UUID.
   *
   * Passing a function registers it directly. Passing a non-plain object registers
   * its matching `on<Type>` method with that object as the call context. All other
   * values are delivered to the currently registered device instance.
   *
   * @param {string} uuid Target device UUID.
   * @param {string} type Message type, normally one of the class lifecycle constants.
   * @param {*|Function|object} [message] Listener, listener context, or message payload.
   * @param {...*} args Additional values forwarded during delivery.
   * @returns {Promise<*>} Delivery result, or `undefined` after registration or when no device matches.
   * @throws {*} When delivery to the target device rejects.
   */
  static async message(uuid, type, message = undefined, ...args) {
    // This static entry point either registers a listener for a device UUID or
    // forwards a message to the matching live HomeKitDevice instance.
    if (typeof uuid !== 'string' || uuid === '' || typeof type !== 'string' || type === '') {
      return;
    }

    // A function registers directly as a listener. A non plain object registers
    // its matching on<Type>() method with that object retained as the context.
    // Plain objects and primitive values remain message payloads for delivery.
    if (typeof message === 'function' || (typeof message === 'object' && message !== null && message?.constructor !== Object)) {
      // Listener storage is created lazily because most UUID/type pairs have no
      // externally registered handlers.
      if (HomeKitDevice.#listeners.has(uuid) === false) {
        HomeKitDevice.#listeners.set(uuid, new Map());
      }
      let listeners = HomeKitDevice.#listeners.get(uuid);
      if (listeners.has(type) === false) {
        listeners.set(type, []);
      }
      let handlers = listeners.get(type);

      let handler = undefined;
      let context = undefined;

      if (typeof message === 'function') {
        handler = message;
        context = undefined;
      } else {
        context = message;
        handler = typeof type === 'string' ? type.match(/\.?(on[A-Z][a-zA-Z0-9]*)$/)?.[1] : undefined;
      }

      // Avoid invoking the same handler/context pair more than once when a
      // host application discovers or registers the same device repeatedly.
      if (handler !== undefined) {
        if (handlers.find((h) => h.handler === handler && h.context === context) === undefined) {
          handlers.push({ handler, context });
        }
      }

      return;
    }

    // Delivery is a no op when the UUID has no currently registered instance.
    return HomeKitDevice.#deviceRegistry.get(uuid)?.message?.(type, message, ...args);
  }

  /**
   * Route a lifecycle or custom message through subclass hooks and registered handlers.
   *
   * Named hooks are invoked from the most-derived prototype toward base prototypes.
   * Object results from hooks and registered handlers are merged, with registered
   * handler fields taking precedence.
   * Handler failures are logged without interrupting remaining handlers or
   * required lifecycle cleanup. Dispatch then rejects with the first handler error.
   * All messages are ordered per device, including hooks and persistence.
   * State changes after teardown are ignored; REMOVE remains available after SHUTDOWN.
   * Nested messages complete within their owning operation, regardless of type.
   * Overlapping state ownership and recursive routes reject rather than losing state or waiting on themselves.
   *
   * @param {string} type Message type used to resolve the corresponding `on<Type>` hook.
   * @param {*} [message] Message payload.
   * @param {...*} args Additional values forwarded to hooks and registered handlers.
   * @returns {Promise<*>} Handler result, merged object results, or `undefined`; `false` is a valid result.
   * @throws {*} The first handler error, a dispatch error, or a lifecycle wait-cycle error.
   */
  message(type, message, ...args) {
    if (typeof type !== 'string' || type === '') {
      return Promise.resolve();
    }

    return this.#queueMessage(type, () => this.#dispatchMessage(type, message, ...args));
  }

  /**
   * Order device operations and reject submissions that would wait on themselves.
   *
   * @param {string} type Message type for rejection diagnostics.
   * @param {Function} operation Async setup or dispatch to execute.
   * @returns {Promise<*>} Operation result, preserving its rejection.
   * @private
   */
  #queueMessage(type, operation) {
    let parent = HomeKitDevice.#lifecycleContext.getStore();
    let caller = undefined;
    let owner = undefined;
    for (let context = parent; context !== undefined; context = context.parent) {
      if (context.active === true) {
        caller ??= context;
        if (context.device === this) {
          // Every nested route belongs to its caller; reject recursive routes
          // and returns through another device that would wait on an ancestor.
          if (parent.device !== this || context.type === type) {
            let rejected = Promise.reject(new Error('Reentrant lifecycle message "' + type + '" on the same device'));
            // Direct recursion fails the calling hook even if it ignores the promise.
            // Ancestor calls and shutdown broadcasts handle their own rejections.
            if (caller === context && context.type === type && type !== HomeKitDevice.SHUTDOWN) {
              rejected.catch(() => {
                // The hook collects the original rejection when it settles its children.
              });
              caller.children.push(rejected);
            }
            return rejected;
          }
          owner ??= context;
        }
      }
    }

    // Independent roots can also form a cycle. Treat outstanding cross-device
    // submissions as waits and reject before extending either queue.
    let waiting = undefined;
    if (caller !== undefined && owner === undefined) {
      let remaining = [this];
      let seen = new Set();
      while (remaining.length > 0) {
        let device = remaining.pop();
        if (device === caller.device) {
          return Promise.reject(new Error('Lifecycle message "' + type + '" would create a cross-device wait cycle'));
        }
        if (seen.has(device) === false) {
          seen.add(device);
          remaining.push(...(device.#waiting?.keys() ?? []));
        }
      }
      // Capture this slot's map so a late completion cannot release a later slot's wait.
      caller.device.#waiting ??= new Map();
      waiting = caller.device.#waiting;
      waiting.set(this, (waiting.get(this) ?? 0) + 1);
    }

    // An active state owner rejects nested shutdown during dispatch. Such a
    // rejected request must not stop publication; accepted hooks stay queued.
    if (type === HomeKitDevice.SHUTDOWN && owner?.stateOwner?.active !== true) {
      this.#shutdownAbort?.abort();
    }

    let pending = (owner === undefined ? this.#lifecycleTail : owner.tail ?? Promise.resolve()).then(async () => {
      let context = {
        device: this, type, active: true, parent, stateOwner: owner?.stateOwner, children: [],
      };
      return HomeKitDevice.#lifecycleContext.run(context, async () => {
        let result = undefined;
        let failure = undefined;
        try {
          try {
            result = await operation();
          } catch (error) {
            failure = { reason: error };
          }
          // Each operation waits for its own children, including work submitted
          // outside hooks. A child settles only after its descendants have settled.
          while (context.children.length > 0) {
            let children = await Promise.allSettled(context.children.splice(0));
            failure ??= children.find((child) => child.status === 'rejected');
          }
          if (failure !== undefined) {
            throw failure.reason;
          }
          return result;
        } finally {
          context.active = false;
          if (owner === undefined) {
            this.#waiting?.clear();
            this.#waiting = undefined;
            // Keep in-progress shutdown visible to later global callers until
            // hooks, descendants, and lifecycle cleanup have all settled.
            if (this.#lifecycleState === HomeKitDevice.SHUTDOWN && HomeKitDevice.#deviceRegistry.get(this.#uuid) === this) {
              HomeKitDevice.#deviceRegistry.delete(this.#uuid);
              HomeKitDevice.#listeners.delete(this.#uuid);
            }
          }
        }
      });
    });
    if (waiting !== undefined) {
      pending = pending.finally(() => {
        let count = waiting.get(this) ?? 0;
        if (count > 1) {
          waiting.set(this, count - 1);
        } else {
          waiting.delete(this);
        }
      });
    }
    let settled = pending.catch(() => {
      // Preserve caller rejections while allowing later submissions to run.
    });
    if (owner !== undefined) {
      owner.tail = settled;
      owner.children.push(pending);
    } else {
      this.#lifecycleTail = settled;
    }
    return pending;
  }

  /**
   * Execute one message after the lifecycle ordering boundary, including cache persistence.
   * State/resource handlers claim the context until their commit or cleanup finishes.
   * Descendant handlers may use those resources but cannot take overlapping ownership.
   *
   * @param {string} type Message type.
   * @param {*} message Message payload.
   * @param {...*} args Additional hook arguments.
   * @returns {Promise<*>} Dispatch result.
   * @private
   */
  async #dispatchMessage(type, message, ...args) {
    // Only work inside unfinished state/resource ownership can use teardown resources.
    let context = HomeKitDevice.#lifecycleContext.getStore();
    if (
      context?.stateOwner?.active !== true &&
      (this.#lifecycleState === HomeKitDevice.REMOVE ||
        (this.#lifecycleState === HomeKitDevice.SHUTDOWN && type !== HomeKitDevice.REMOVE))
    ) {
      return;
    }
    if (
      (message === undefined || message === null) &&
      (type === HomeKitDevice.ADD || type === HomeKitDevice.REMOVE)
    ) {
      // Normalise undefined or null message to empty object only for lifecycle types that expect object payloads
      message = {};
    }

    // Keep subclass hook and externally registered handler results separate until
    // dispatch completes. handled tracks routing, while failed records a trapped
    // handler error without preventing remaining cleanup or handlers from running.
    let result = { call: undefined, handler: undefined };
    let failed = false;
    let failure = undefined;
    let handled = false;
    // REMOVE can run after shutdown has released this UUID to another instance.
    let handler = HomeKitDevice.#deviceRegistry.get(this.#uuid) === this
      ? HomeKitDevice.#listeners.get(this.#uuid)?.get(type) ?? []
      : [];
    try {
      // Resolve the named hook, such as HomeKitDevice.onAdd -> onAdd.
      let methodName = typeof type === 'string' ? type.match(/\.?(on[A-Z][a-zA-Z0-9]*)$/)?.[1] : undefined;

      // Run named hooks before registered listeners, retaining separate results and
      // deduplication scopes so precedence and inheritance behaviour stay intact.
      const callLifecycleHooks = async (hookName, params, handlerLabel = 'handler for ' + type) => {
        let result = { call: undefined, handler: undefined };
        for (let [source, hooks] of [
          ['call', typeof hookName === 'string' ? [{ handler: hookName, context: this }] : []],
          ['handler', handler],
        ]) {
          let results = [];
          let called = [];
          for (let item of hooks) {
            let context = item?.context ?? this;
            let method = item?.handler;
            let current = context;
            let seen = new Set();
            let label =
              typeof method === 'string'
                ? (context?.constructor?.name ?? 'handler') + '.' + method
                : 'registered ' + handlerLabel;

            // Resolve named methods at each level after the preceding hook completes.
            // Every override retains the original receiver, including listener objects.
            while (current !== null && typeof current === 'object' && seen.has(current) === false) {
              seen.add(current);
              let fn = typeof method === 'string' ? current[method] : method;
              if (typeof fn === 'function' && called.some((call) => call.fn === fn && call.context === context) === false) {
                called.push({ fn, context });
                try {
                  results.push(await fn.apply(context, params));
                } catch (error) {
                  // Keep the first error, but continue with the remaining handlers.
                  if (failed === false) {
                    failure = error;
                  }
                  failed = true;
                  // Setup/update stack traces are diagnostic detail. Keep other
                  // lifecycle failures at their existing warning level.
                  let level = type === HomeKitDevice.ADD || type === HomeKitDevice.UPDATE
                    ? LOG_LEVELS.DEBUG : LOG_LEVELS.WARN;
                  this.log?.[level]?.('Error in %s(): %s', label, String(error?.stack || error));
                } finally {
                  // Finish work owned by this hook before the next hook, commit or cleanup.
                  let lifecycle = HomeKitDevice.#lifecycleContext.getStore();
                  await lifecycle?.tail;
                  // Include nested messages the hook started without awaiting them.
                  while (lifecycle.children.length > 0) {
                    for (let child of await Promise.allSettled(lifecycle.children.splice(0))) {
                      if (child.status === 'rejected' && failed === false) {
                        failed = true;
                        failure = child.reason;
                      }
                    }
                  }
                }
              }

              // Direct functions run once; named hooks continue through the live chain.
              current = typeof method === 'string' ? Object.getPrototypeOf(current) : undefined;
            }
          }

          // Preserve scalar results and the ordered array returned by multiple hooks.
          result[source] = results.length === 0 ? undefined : results.length === 1 ? results[0] : results;
        }
        return result;
      };

      // Snapshot the bridged HAP structure, metadata, and owned context that Homebridge persists
      // through its HAP updatePlatformAccessories() API. Matter is handled separately.
      const snapshotAccessoryCache = (accessory) => {
        let information = accessory?.getService?.(this.hap.Service.AccessoryInformation);
        return {
          displayName: accessory?.displayName,
          // Retain independent values so hook mutations cannot alter the before snapshot.
          context: structuredClone(accessory?.context?.[this.constructor.PERSISTENCE_NAMESPACE]),
          information: Array.isArray(information?.characteristics)
            ? information.characteristics
                .map((characteristic) => ({
                  UUID: characteristic.UUID,
                  value: structuredClone(characteristic.value),
                }))
                .sort((a, b) => a.UUID.localeCompare(b.UUID))
            : [],
          services: Array.isArray(accessory?.services)
            ? accessory.services
                .map((service) => ({
                  UUID: service.UUID,
                  subtype: service.subtype ?? '',
                  characteristics:
                    Array.isArray(service.characteristics) === true
                      ? service.characteristics.map((characteristic) => characteristic.UUID).sort()
                      : [],
                }))
                .sort((a, b) =>
                  a.UUID === b.UUID ? String(a.subtype).localeCompare(String(b.subtype)) : a.UUID.localeCompare(b.UUID),
                )
            : [],
        };
      };

      // REMOVE discards the accessory. SHUTDOWN can still persist hook changes,
      // but a failed snapshot must never prevent cleanup or leave the device registered.
      let originalAccessory = undefined;
      try {
        if (
          type !== HomeKitDevice.REMOVE &&
          this.accessory?._associatedPlatform !== undefined &&
          typeof this.#platform?.updatePlatformAccessories === 'function'
        ) {
          originalAccessory = snapshotAccessoryCache(this.accessory);
        }
      } catch (error) {
        if (type !== HomeKitDevice.SHUTDOWN) {
          throw error;
        }
        failed = true;
        failure = error;
        this.log?.warn?.('Failed to snapshot HAP cache during shutdown for "%s": %s', this.deviceData.description, String(error));
      }

      // These lifecycle routes run hooks before their setup, cleanup, or SET commit.
      if ([HomeKitDevice.ADD, HomeKitDevice.REMOVE, HomeKitDevice.SET, HomeKitDevice.SHUTDOWN].includes(type) === true) {
        let setValues = undefined;
        if (type === HomeKitDevice.SET) {
          if (message === null || typeof message !== 'object' || message.constructor !== Object) {
            return;
          }

          // Validate only the fields SET can commit. Command-only values stay
          // on the original message for handlers and need not be cloneable.
          let changes = Object.fromEntries(
            Object.entries(message).filter(([key]) => Object.hasOwn(this.deviceData, key) && this.deviceData[key] !== undefined),
          );
          if (this.#validDeviceData({ ...this.deviceData, ...changes }, true) === false) {
            return;
          }
          setValues = structuredClone(changes);
        }

        // Reject overlapping state ownership only after validating the payload.
        if (context.stateOwner?.active === true && context.stateOwner !== context) {
          throw new Error('Reentrant lifecycle message "' + type + '" on the same device');
        }
        context.stateOwner = context;

        // Mark teardown before hooks so addTimer() rejects new timers and resets.
        if (type === HomeKitDevice.REMOVE || type === HomeKitDevice.SHUTDOWN) {
          this.#lifecycleState = type;
        }
        // Shutdown hooks only run while the device is still registered.
        let notify = type !== HomeKitDevice.SHUTDOWN || HomeKitDevice.#deviceRegistry.has(this.#uuid);
        if (notify === true) {
          if (type === HomeKitDevice.SHUTDOWN) {
            this?.log?.debug?.('Notifying device "%s" of shutdown', this.deviceData.description);
          }
          await callLifecycleHooks(methodName, [message, ...args]);
          if (type === HomeKitDevice.REMOVE) {
            this?.log?.warn?.('Notified to remove device "%s"', this.deviceData.description);
          }
          if (type === HomeKitDevice.REMOVE || type === HomeKitDevice.SHUTDOWN) {
            // Hooks finish before timers and instance listeners are cleared.
            // Snapshot handles because removeTimer() updates the Map.
            for (let timerHandle of [...this.#timers.keys()]) {
              this.removeTimer(timerHandle);
            }
            this?.removeAllListeners?.();
          }
        }
        handled = true;

        // Special setup for ADD
        if (type === HomeKitDevice.ADD) {
          // After the accessory is initialised and onAdd has run, link or unlink any EveHome services
          for (let service of [...(this.accessory?.services || [])]) {
            let options = service?.[SERVICE_OPTIONS];
            delete service?.[SERVICE_OPTIONS];

            // Link configured history after service setup.
            if (this.deviceData?.eveHistory === true && options?.history !== undefined) {
              this.historyService?.linkToEveHome?.(service, options.history);
            }

            // Otherwise unlink in case it was previously enabled and has now been disabled.
            if (this.deviceData?.eveHistory !== true) {
              // Cached history survives a restart even when disabled history has not
              // registered its custom HAP class. Remove it intact by its stable UUID.
              if (service?.UUID === 'E863F007-079E-48FF-8F27-9C2605A29F52') {
                this.accessory.removeService(service);
                continue;
              }

              for (let characteristic of [...(service.characteristics || [])]) {
                // EveHome history characteristics have UUIDs that start with E863F1 as defined in HomeKitHistory.js
                // If we find any, remove them from the service to unlink from EveHome
                if (characteristic?.UUID?.startsWith?.('E863F1') === true && typeof service?.removeCharacteristic === 'function') {
                  service.removeCharacteristic(characteristic);
                }
              }
            }
          }
        }

        // Special teardown for REMOVE
        if (type === HomeKitDevice.REMOVE) {
          // Recheck after awaited hooks. Clear late listeners only if no replacement owns the UUID.
          let registered = HomeKitDevice.#deviceRegistry.get(this.#uuid);
          if (registered === this || registered === undefined) {
            HomeKitDevice.#deviceRegistry.delete(this.#uuid);
            HomeKitDevice.#listeners.delete(this.#uuid);
          }

          try {
            try {
              // Unregister protocol representations after instance cleanup.
              if (
                this.accessory !== undefined &&
                typeof this.#platform?.unregisterPlatformAccessories === 'function' &&
                (this.accessory?._associatedPlugin !== HomeKitDevice.PLUGIN_NAME ||
                  this.accessory?._associatedPlatform !== undefined)
              ) {
                await this.#platform.unregisterPlatformAccessories(HomeKitDevice.PLUGIN_NAME, HomeKitDevice.PLATFORM_NAME, [
                  this.accessory,
                ]);
              }
            } finally {
              // Matter teardown must still run when HAP teardown fails.
              if (
                this.matterAccessory !== undefined &&
                typeof this.matter?.unregisterPlatformAccessories === 'function'
              ) {
                await this.matter.unregisterPlatformAccessories(HomeKitDevice.PLUGIN_NAME, HomeKitDevice.PLATFORM_NAME, [
                  this.matterAccessory,
                ]);
              }
            }
          } catch (error) {
            this?.log?.warn?.(
              'Failed to unregister accessory "%s": %s',
              this.deviceData.description,
              String(error?.stack || error),
            );
          }

          if (this.accessory !== undefined && this.#platform === undefined) {
            await this.#unpublish(this.accessory, this.log);
          }

          this.deviceData = {};
          this.accessory = undefined;
          this.matterAccessory = undefined;
          this.historyService = undefined;
          this.hap = undefined;
          this.matter = undefined;
          this.log = undefined;
          this.#uuid = undefined;
          this.#platform = undefined;
        }

        // Commit the validated snapshot only after all handlers succeed.
        if (type === HomeKitDevice.SET && failed === false) {
          Object.assign(this.deviceData, setValues);
        }
      } else if (type === HomeKitDevice.UPDATE) {
        if (
          message === null ||
          typeof message !== 'object' ||
          message.constructor !== Object ||
          this.#validDeviceData(message) === false
        ) {
          return;
        }

        // Reject overlapping state ownership only after validating the payload.
        if (context.stateOwner?.active === true && context.stateOwner !== context) {
          throw new Error('Reentrant lifecycle message "' + type + '" on the same device');
        }
        context.stateOwner = context;

        let { merged, changed } = this.#mergeDeviceData(message);

        if (this.#validDeviceData(merged, true) !== true) {
          return;
        }

        // Metadata stays in sync even when no update hook needs to run.
        await this.#updateAccessoryMetadata(merged);

        // Notify before update hooks, but defer notification failures until
        // the incoming state and bridged accessory changes have been committed.
        if (typeof merged.online === 'boolean' && merged.online !== this.deviceData.online) {
          if (merged.online === true) {
            this.log?.success?.('Device "%s" is online', merged.description);
          } else {
            this.log?.warn?.('Device "%s" is offline', merged.description);
          }

          try {
            await this.#dispatchMessage(merged.online === true ? HomeKitDevice.ONLINE : HomeKitDevice.OFFLINE);
          } catch (error) {
            failed = true;
            failure = error;
          }
        }

        if (changed === true || (typeof args?.[0] === 'object' && args?.[0]?.force === true)) {
          await callLifecycleHooks('onUpdate', [merged, ...args], 'handler for UPDATE');
        }

        // UPDATE retains incoming state even when a hook reports a failure.
        this.deviceData = structuredClone(merged);

        handled = true;
      } else if (type === HomeKitDevice.HISTORY) {
        let [target, entry, options = {}] = [message, args[0], args[1]];
        let skipHistory = false;

        // Validate history payloads here for both wrapper and direct message calls.
        if (
          this.historyService !== null &&
          typeof this.historyService === 'object' &&
          typeof this.historyService?.addHistory === 'function' &&
          entry !== null &&
          typeof entry === 'object' &&
          entry.constructor === Object &&
          target !== null &&
          typeof target === 'object' &&
          typeof target.UUID === 'string' &&
          target.UUID !== '' &&
          options !== null &&
          typeof options === 'object' &&
          options.constructor === Object
        ) {
          // History expects epoch seconds. Mutate the caller's entry only when it
          // did not provide a finite number; coercion can leave invalid types in persisted history.
          if (Number.isFinite(entry?.time) === false) {
            entry.time = Math.floor(Date.now() / 1000);
          }

          // Unless forced, compare all payload fields except time with the last
          // entry. Deep comparison preserves nested value types and ignores object key order.
          if (options?.force !== true && typeof this.historyService?.lastHistory === 'function') {
            let last = this.historyService.lastHistory(target);
            if (last !== null && typeof last === 'object') {
              let changed = Object.keys(entry).some((key) => {
                if (key === 'time') {
                  return false;
                }
                let value = entry[key];
                let lastValue = last[key];
                return value !== null && typeof value === 'object'
                  ? isDeepStrictEqual(value, lastValue) === false
                  : value !== lastValue;
              });
              if (changed === false) {
                skipHistory = true;
              }
            }
          }

          if (skipHistory === false) {
            // EveHome owns time gap suppression; pass only a finite numeric value
            // and let the history service report whether it accepted the entry.
            let historyResult = await this.historyService.addHistory(
              target,
              entry,
              Number.isFinite(Number(options?.timegap)) === true ? Number(options.timegap) : undefined,
            );

            if (historyResult !== false) {
              // Notify hooks only after the entry was accepted by the history service.
              await callLifecycleHooks('onHistory', [target, entry, options], 'handler for HISTORY');
            }
          }
        }

        handled = true;
      }

      // Route GET and custom messages through the same hook/listener sequence.
      if (handled === false && (typeof this?.[methodName] === 'function' || handler.length > 0)) {
        result = await callLifecycleHooks(methodName, [message, ...args]);
        handled = true;
      }

      // Fall back to onMessage only when no named hook or registered listener matched.
      if (handled === false && typeof this?.onMessage === 'function') {
        result = await callLifecycleHooks('onMessage', [type, message, ...args]);
        handled = true;
      }

      // Persist bridged HAP changes made by hooks or registered listeners.
      if (originalAccessory !== undefined && this.accessory?._associatedPlatform !== undefined) {
        let updatedAccessory = snapshotAccessoryCache(this.accessory);
        if (isDeepStrictEqual(originalAccessory, updatedAccessory) === false) {
          try {
            await this.#platform.updatePlatformAccessories([this.accessory]);
          } catch (error) {
            // Retry once within this dispatch without retaining class state.
            // A second failure reaches the message boundary and is reported.
            this?.log?.warn?.('Retrying HAP cache update for "%s": %s', this.deviceData.description, String(error?.stack || error));
            await this.#platform.updatePlatformAccessories([this.accessory]);
          }
        }
      }

      // No handler at all, including onMessage().
      if (handled === false) {
        this?.log?.debug?.('Unhandled message type "%s" for device "%s"', type, this.deviceData.description);
      }

      if (failed === false && (typeof result.call === 'object' || typeof result.handler === 'object')) {
        // Object results form one response; registered handler fields win when
        // both sources provide the same key because they are assigned last.
        return Object.assign({}, result.call ?? {}, result.handler ?? {});
      }
    } catch (error) {
      this?.log?.warn?.(
        'Unhandled error while processing message "%s" for device "%s": %s',
        type,
        this.deviceData?.description,
        typeof error?.stack === 'string' ? error.stack : String(error),
      );
      throw error;
    }
    // Reject outside the dispatch catch so an already logged handler failure is
    // forwarded unchanged after cleanup, without being logged a second time.
    if (failed === true) {
      throw failure;
    }
    return result.call !== undefined ? result.call : result.handler;
  }

  /**
   * Register a named one-shot, repeating, or delayed repeating timer.
   *
   * When no callback is supplied, each invocation dispatches a `TIMER` message
   * containing the timer handle and configured message fields.
   * Creation and reset return `false` once shutdown or removal starts.
   *
   * @param {string} timerHandle Device-scoped timer name.
   * @param {HomeKitTimerOptions} [options={}] Timer schedule and payload.
   * @param {HomeKitTimerCallback} [callback] Direct callback used instead of message dispatch.
   * @returns {boolean} `true` when the timer exists after the call, otherwise `false`.
   */
  addTimer(timerHandle, options = {}, callback = undefined) {
    // In-flight callbacks must not recreate timers after teardown has started.
    if (this.#lifecycleState !== undefined) {
      return false;
    }

    // Register a timer (timeout, interval, or both) that either calls a callback or dispatches via message system
    // Supports three patterns:
    //   - delay only: fires once after delay (e.g., motion cooldown)
    //   - interval only: fires repeatedly (e.g., periodic polling)
    //   - delay + interval: fires once after delay, then repeats (e.g., initial delay before polling)
    // Returns true if timer was added, false if invalid parameters or duplicate (use reset:true to replace)
    if (typeof timerHandle !== 'string' || timerHandle === '') {
      return false;
    }

    if (options === null || typeof options !== 'object' || options.constructor !== Object) {
      options = {};
    }

    let delay = Number.isFinite(Number(options?.delay)) && Number(options.delay) > 0 ? Number(options.delay) : 0;
    let interval = Number.isFinite(Number(options?.interval)) && Number(options.interval) > 0 ? Number(options.interval) : 0;
    let reset = options?.reset === true;
    let timerMessage =
      typeof options?.message === 'object' && options.message !== null && options.message.constructor === Object ? options.message : {};

    // Nothing to schedule
    if (delay === 0 && interval === 0) {
      return false;
    }

    // Extend/reset existing timer (eg. motion cooldown)
    if (reset === true) {
      this.removeTimer(timerHandle);
    }

    // If we didn't reset and one exists, keep it
    if (reset === false && this.#timers.has(timerHandle) === true) {
      return true;
    }

    let entry = {
      delay: delay,
      interval: interval,
      timeout: undefined,
      intervalHandle: undefined,
      started: Date.now(),
      message: timerMessage,
      callback: typeof callback === 'function' ? callback : undefined,
      running: false,
      cancelled: false,
    };

    let fire = (removeAfterRun = false) => {
      // Prevent overlapping timer executions and ignore cancelled timers
      if (entry.running === true || entry.cancelled === true) {
        return;
      }

      entry.running = true;

      // Timers submit independent work, even when created inside a suspended
      // hook. Detach its async context; synchronous throws still reach cleanup.
      HomeKitDevice.#lifecycleContext.exit(() => Promise.resolve()
        .then(() =>
          typeof entry.callback === 'function'
            ? entry.callback(timerHandle, entry.message)
            : this.message(HomeKitDevice.TIMER, {
                timer: timerHandle,
                ...entry.message,
              }),
        )
        .catch(() => {
          // Surface direct callback failures while retaining timer cleanup and
          // allowing repeating timers to attempt their next scheduled invocation.
          this?.log?.warn?.('Timer callback failed for "%s"', this.deviceData.description);
        })
        .finally(() => {
          if (entry.cancelled === true) {
            return;
          }

          entry.running = false;

          if (removeAfterRun === true) {
            this.removeTimer(timerHandle);
          }
        }));
    };

    if (delay > 0) {
      // Fire after the delay, then repeat only when an interval is configured.
      entry.timeout = setTimeout(() => {
        entry.timeout = undefined;
        fire(interval === 0);

        // Skip repetition if the timer was cancelled or replaced.
        if (
          interval > 0 &&
          entry.cancelled === false &&
          this.#timers.get(timerHandle) === entry
        ) {
          entry.intervalHandle = setInterval(fire, interval);
        }
      }, delay);
    } else {
      entry.intervalHandle = setInterval(fire, interval);
    }

    this.#timers.set(timerHandle, entry);
    return true;
  }

  /**
   * Cancel and remove a named timer.
   *
   * @param {string} timerHandle Device-scoped timer name.
   * @returns {boolean} `true` when the handle is valid, including when already absent; otherwise `false`.
   */
  removeTimer(timerHandle) {
    // Clear a timer by handle. Returns true even if timer doesn't exist (idempotent, safe to call multiple times)
    if (typeof timerHandle !== 'string' || timerHandle === '') {
      return false;
    }

    if (this.#timers.has(timerHandle) === false) {
      return true;
    }

    let entry = this.#timers.get(timerHandle);

    // Mark as cancelled so any in-flight async completion knows it's no longer valid
    entry.cancelled = true;

    try {
      clearTimeout(entry?.timeout);
      clearInterval(entry?.intervalHandle);
      // eslint-disable-next-line no-unused-vars
    } catch (error) {
      // Empty
    }

    // Defensive cleanup
    entry.timeout = undefined;
    entry.intervalHandle = undefined;
    entry.running = false;

    this.#timers.delete(timerHandle);
    return true;
  }

  /**
   * Test whether a named timer is currently registered.
   *
   * @param {string} timerHandle Device-scoped timer name.
   * @returns {boolean} Whether the timer is registered.
   */
  hasTimer(timerHandle) {
    // Check if a timer with this handle is currently active/registered
    if (typeof timerHandle !== 'string' || timerHandle === '') {
      return false;
    }

    return this.#timers.has(timerHandle) === true;
  }

  /**
   * Resolve or create a HAP service, apply service flags and defer its history configuration.
   *
   * @param {Function|object|HomeKitCustomService} serviceType HAP service type or custom definition.
   * @param {string} [name=''] Display name used when a service is created.
   * @param {string} [subType] Stable subtype used to distinguish services of the same type.
   * @param {HomeKitServiceOptions} [options] Service flags and optional HomeKitHistory configuration.
   * @returns {object|undefined} Existing or newly created HAP service.
   * @throws {Error} When its registry name or UUID conflicts, or the resolved UUID/subtype differs.
   */
  addService(serviceType, name = '', subType = undefined, options = undefined) {
    let service = undefined;
    let customName = undefined;

    // Work only with a HAP accessory exposing every lookup and creation method
    // needed by this helper. Matter-only devices therefore return undefined
    // without requiring callers to add a separate protocol guard.
    if (
      serviceType !== undefined &&
      typeof this?.accessory?.getService === 'function' &&
      typeof this?.accessory?.getServiceById === 'function' &&
      typeof this?.accessory?.addService === 'function'
    ) {
      // Custom definitions follow the same registration pattern as characteristics.
      // Existing service constructors pass through unchanged.
      if (
        typeof serviceType === 'object' && serviceType !== null &&
        (Object.hasOwn(serviceType, 'uuid') === true || Object.hasOwn(serviceType, 'name') === true)
      ) {
        if (typeof this.hap?.Service !== 'function') {
          return undefined;
        }

        let { name: typeName, uuid, required = [], optional = [] } = serviceType;
        // The type name is distinct from each instance's display name and subtype.
        let className = typeName.replace(/\s/g, '');
        let type = this.hap.Service[className];
        if (type !== undefined) {
          // Repeated definitions reuse the first class, including its characteristic lists.
          if (typeof type !== 'function' || typeof type.UUID !== 'string' || type.UUID.toUpperCase() !== uuid.toUpperCase()) {
            throw new Error('HAP service name already registered: ' + className);
          }
        } else {
          // A service UUID must not acquire another registry name, including standard types.
          for (let [registeredName, registeredType] of Object.entries(this.hap.Service)) {
            if (typeof registeredType?.UUID === 'string' && registeredType.UUID.toUpperCase() === uuid.toUpperCase()) {
              throw new Error('HAP service UUID already registered as: ' + registeredName);
            }
          }

          type = {
            [className]: class extends this.hap.Service {
              static UUID = uuid;

              constructor(displayName, subtype) {
                super(displayName, uuid, subtype);

                // Populate new instances. Cached instances keep their existing characteristics.
                for (let characteristic of required) {
                  if (this.testCharacteristic(characteristic) === false) {
                    this.addCharacteristic(characteristic);
                  }
                }
                for (let characteristic of optional) {
                  this.addOptionalCharacteristic(characteristic);
                }
              }
            },
          }[className];
          customName = className;
        }
        serviceType = type;
      }

      // A subtype identifies one of several services with the same type. Without
      // one, reuse the accessory's primary service of that type.
      if (subType !== undefined) {
        service = this.accessory.getServiceById(serviceType, subType);
      } else {
        service = this.accessory.getService(serviceType);
      }

      // Create only when lookup found no match, making repeated setup idempotent.
      if (service === undefined) {
        service = this.accessory.addService(serviceType, name, subType);
      }

      // Cached services can have a generic constructor. UUID and the requested
      // subtype identify the instance before registration or Eve configuration.
      if (
        typeof service?.UUID !== 'string' || typeof serviceType.UUID !== 'string' ||
        service.UUID.toUpperCase() !== serviceType.UUID.toUpperCase() ||
        (subType !== undefined && service.subtype !== subType)
      ) {
        throw new Error('HAP accessory returned a service with an unexpected UUID or subtype');
      }

      // Failed construction or resolution leaves this name available for a corrected definition.
      if (customName !== undefined) {
        this.hap.Service[customName] = serviceType;
      }

      if (options !== null && typeof options === 'object' && options.constructor === Object) {
        // Explicit booleans update both new and cached services. Omitted flags
        // leave the current state unchanged, while false clears a flag.
        if (typeof options.primary === 'boolean') {
          service.setPrimaryService(options.primary);
        }
        if (typeof options.hidden === 'boolean') {
          service.setHiddenService(options.hidden);
        }

        if (options.history !== null && typeof options.history === 'object' && options.history.constructor === Object) {
          // Retain setup options under our own key. ADD consumes history only
          // after onAdd has finished building all services and characteristics.
          service[SERVICE_OPTIONS] = options;
        }
      }
    }

    return service;
  }

  /**
   * Remove a HAP service instance or a service resolved from its type and subtype.
   *
   * @param {object|Function} serviceOrType Existing HAP service or service type.
   * @param {string} [subType] Subtype used when resolving a service type.
   * @returns {boolean} `true` when a service was removed.
   */
  removeService(serviceOrType, subType = undefined) {
    let service = undefined;

    // Callers may pass either the concrete service returned by addService() or a
    // service constructor to resolve. instanceof is guarded because Matter-only
    // devices and incomplete HAP stubs do not expose the Service base class.
    let isServiceInstance = typeof this?.hap?.Service === 'function' && serviceOrType instanceof this.hap.Service;

    // A missing HAP accessory is a safe no-op rather than an exceptional path.
    if (typeof this?.accessory?.removeService !== 'function') {
      return false;
    }

    // A foreign or detached instance can share the UUID of a current service.
    if (isServiceInstance === true) {
      if (this.accessory.services?.includes(serviceOrType) !== true) {
        return false;
      }
      service = serviceOrType;
    } else if (
      serviceOrType !== undefined &&
      typeof this?.accessory?.getService === 'function' &&
      typeof this?.accessory?.getServiceById === 'function'
    ) {
      // Resolve by subtype when several services share a type; otherwise target
      // the accessory's primary service of that type.
      if (subType !== undefined) {
        service = this.accessory.getServiceById(serviceOrType, subType);
      } else {
        service = this.accessory.getService(serviceOrType);
      }
    }

    // Report absence explicitly so callers can distinguish it from removal.
    if (service === undefined) {
      return false;
    }

    // Delegate structural cleanup to HAP and report that a service was removed.
    this.accessory.removeService(service);
    return true;
  }

  /**
   * Resolve or add a HAP characteristic, then apply its handlers, properties, and initial value.
   * Registered callbacks retain explicit HAP errors and numeric statuses. Other failures
   * become communication errors with the original failure retained as cause.
   *
   * @param {object} service HAP service receiving the characteristic.
   * @param {Function|object|HomeKitCustomCharacteristic} characteristicType HAP type or custom definition.
   * @param {HomeKitCharacteristicOptions} [options={}] Characteristic behavior and metadata.
   * @returns {object|undefined} Resolved HAP characteristic.
   * @throws {TypeError} When static values overwrite constructor properties.
   * @throws {Error} When its registry name or UUID conflicts, or the service resolves a different UUID.
   */
  addCharacteristic(service, characteristicType, { props, onSet, onGet, initialValue } = {}) {
    let characteristic = undefined;
    let customName = undefined;

    // Work only with a HAP service like object exposing the complete surface this
    // helper needs. Returning undefined keeps the method safe for absent HAP
    // representations and prevents partially configuring an incompatible object.
    if (
      characteristicType !== undefined &&
      typeof service?.getCharacteristic === 'function' &&
      typeof service?.testCharacteristic === 'function' &&
      typeof service?.addCharacteristic === 'function' &&
      typeof service?.addOptionalCharacteristic === 'function'
    ) {
      // Custom definitions use lowercase name/uuid fields. Existing HAP types
      // pass through unchanged and use the same attachment code below.
      if (
        typeof characteristicType === 'object' && characteristicType !== null &&
        (Object.hasOwn(characteristicType, 'uuid') === true || Object.hasOwn(characteristicType, 'name') === true)
      ) {
        // Matter-only devices do not register HAP types, even if handed a service stub.
        if (typeof this.hap?.Characteristic !== 'function') {
          return undefined;
        }

        let { name, uuid, props: definitionProps, values } = characteristicType;
        // Keep the display name, but remove spaces for registry access:
        // 'Custom State' becomes this.hap.Characteristic.CustomState.
        let className = name.replace(/\s/g, '');
        let type = this.hap.Characteristic[className];
        if (type !== undefined) {
          // The first registration owns the defaults and static values. Later
          // calls reuse that class only when its UUID still matches this name.
          if (typeof type !== 'function' || typeof type.UUID !== 'string' || type.UUID.toUpperCase() !== uuid.toUpperCase()) {
            throw new Error('HAP characteristic name already registered: ' + className);
          }
        } else {
          // A UUID owns one registered name, including standard HAP types.
          // Check only new registrations; repeated setup keeps its existing type.
          for (let [registeredName, registeredType] of Object.entries(this.hap.Characteristic)) {
            if (typeof registeredType?.UUID === 'string' && registeredType.UUID.toUpperCase() === uuid.toUpperCase()) {
              throw new Error('HAP characteristic UUID already registered as: ' + registeredName);
            }
          }

          // Give the subclass its registry name and let HAP initialise each
          // instance from the definition's props and format-specific default value.
          type = {
            [className]: class extends this.hap.Characteristic {
              static UUID = uuid;

              constructor() {
                super(name, uuid, definitionProps);
                this.value = this.getDefaultValue();
              }
            },
          }[className];

          // Attach named constants to the class, e.g. CustomState.OFF = 0.
          // These are separate from props.validValues, which constrains instance values.
          for (let [key, value] of Object.entries(values ?? {})) {
            // Preserve constructor fields such as UUID, name and prototype.
            if (key in type) {
              throw new TypeError('Custom HAP value cannot overwrite constructor property: ' + key);
            }
            type[key] = value;
          }
          // Remember the pending name; publish it only after HAP attaches the instance.
          customName = className;
        }
        characteristicType = type;
      }

      // Reuse an existing characteristic. If it is merely advertised as optional,
      // use HAP's optional path so the service creates it with the correct metadata.
      if (service.testCharacteristic(characteristicType) === false) {
        if (
          Array.isArray(service?.optionalCharacteristics) === true &&
          service.optionalCharacteristics.includes(characteristicType) === true
        ) {
          service.addOptionalCharacteristic(characteristicType);
        } else {
          service.addCharacteristic(characteristicType);
        }
      }

      // Resolve the single existing or new instance before attaching any behavior.
      characteristic = service.getCharacteristic(characteristicType);
      // Cached instances may have a generic constructor; UUID is their identity.
      // Reject a bad service result before registering the type or changing its handlers/value.
      if (
        typeof characteristic?.UUID !== 'string' || typeof characteristicType.UUID !== 'string' ||
        characteristic.UUID.toUpperCase() !== characteristicType.UUID.toUpperCase()
      ) {
        throw new Error('HAP service returned a characteristic with an unexpected UUID');
      }

      // Register the new type after HAP has attached it and its UUID has been checked.
      if (customName !== undefined) {
        this.hap.Characteristic[customName] = characteristicType;
      }

      // Translate at the HAP boundary rather than changing errors from internal
      // GET/SET dispatch. Capture this runtime so late failures survive teardown.
      let hap = this.hap;
      let device = this;
      for (let [method, callback] of [['onSet', onSet], ['onGet', onGet]]) {
        if (typeof callback !== 'function') {
          continue;
        }
        let handler = callback;
        if (typeof hap?.HapStatusError === 'function') {
          handler = async function (...args) {
            try {
              // Preserve HAP's callback receiver, arguments and optional result.
              // Keep post-SET callback work inside the lifecycle queue too;
              // otherwise incoming UPDATEs can interleave with its publication.
              return await (method === 'onSet'
                ? device.#queueMessage('Characteristic.onSet', () => callback.apply(this, args))
                : callback.apply(this, args));
            } catch (error) {
              if (error instanceof hap.HapStatusError || typeof error === 'number') {
                throw error;
              }
              let failure = new hap.HapStatusError(hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
              failure.cause = error;
              throw failure;
            }
          };
        }
        characteristic[method](handler);
      }

      // Characteristic constraints such as range, step, unit, and valid values
      // belong to the characteristic instance rather than the containing service.
      if (props !== null && typeof props === 'object' && props.constructor === Object && typeof characteristic.setProps === 'function') {
        // HAP validates the current value during setProps(). When initialising,
        // defer value validation until final props are installed. Restore the old
        // value even on failure, and before updateCharacteristic() emits changes.
        let previousValue = characteristic.value;
        let deferValidation = Number.isFinite(initialValue) === true && typeof service.updateCharacteristic === 'function';
        try {
          if (deferValidation === true) {
            characteristic.value = null;
          }
          characteristic.setProps(props);
        } finally {
          if (deferValidation === true) {
            characteristic.value = previousValue;
          }
        }
      }

      // Initialise through the service API so HAP updates its characteristic value
      // without treating setup as a controller originated onSet operation.
      if (typeof initialValue !== 'undefined' && typeof service?.updateCharacteristic === 'function') {
        service.updateCharacteristic(characteristicType, initialValue);
      }
    }

    return characteristic;
  }

  /**
   * Add or extend a declarative cluster on the pending Matter accessory descriptor.
   *
   * Repeated calls merge attributes and command handlers for the same cluster.
   * Registered callbacks preserve explicit protocol errors; other failures use
   * the runtime's Matter Failure status with the original error retained as cause.
   *
   * @param {string} clusterName Matter cluster descriptor key.
   * @param {HomeKitMatterClusterOptions} [options={}] Initial attributes and command handlers.
   * @returns {Object<string, *>|undefined} Merged initial state, or `undefined` without a Matter descriptor.
   */
  addMatterCluster(clusterName, { initialState, handlers } = {}) {
    // Matter cluster names are descriptor keys, and configuration requires the
    // root Matter descriptor created or restored before onAdd() runs.
    if (
      typeof clusterName !== 'string' ||
      clusterName === '' ||
      typeof this.matterAccessory !== 'object' ||
      this.matterAccessory === null
    ) {
      return;
    }

    // Reuse previously declared attributes and overlay supplied initial state so
    // separate setup steps can extend one cluster without discarding each other.
    let currentClusters =
      typeof this.matterAccessory.clusters === 'object' && this.matterAccessory.clusters !== null
        ? this.matterAccessory.clusters
        : {};
    let currentState =
      typeof currentClusters[clusterName] === 'object' && currentClusters[clusterName] !== null
        ? currentClusters[clusterName]
        : {};
    let nextState =
      initialState !== null && typeof initialState === 'object' && initialState.constructor === Object
        ? { ...currentState, ...initialState }
        : { ...currentState };

    // Matter descriptors are declarative. Replacing the containers keeps repeated
    // helper calls predictable while preserving state already declared for a cluster.
    this.matterAccessory.clusters = { ...currentClusters, [clusterName]: nextState };

    if (handlers !== null && typeof handlers === 'object' && handlers.constructor === Object) {
      // Matter errors belong to this registration boundary even when the same
      // device also exposes HAP. Older runtimes without status types keep their handlers.
      let status = this.matter?.status;
      let commandHandlers = { ...handlers };
      if (typeof status?.Failure === 'function') {
        for (let [name, callback] of Object.entries(commandHandlers)) {
          if (typeof callback !== 'function') {
            continue;
          }
          commandHandlers[name] = async function (...args) {
            try {
              return await callback.apply(this, args);
            } catch (error) {
              if (error instanceof status.Failure || status.isMatterProtocolError?.(error) === true) {
                throw error;
              }
              let failure = new status.Failure('Device communication failed');
              failure.cause = error;
              throw failure;
            }
          };
        }
      }

      // Commands are keyed beneath the same cluster name. Merge them independently
      // from attributes because one cluster commonly declares several commands.
      let currentHandlers =
        typeof this.matterAccessory.handlers === 'object' && this.matterAccessory.handlers !== null
          ? this.matterAccessory.handlers
          : {};
      let clusterHandlers =
        typeof currentHandlers[clusterName] === 'object' && currentHandlers[clusterName] !== null
          ? currentHandlers[clusterName]
          : {};
      this.matterAccessory.handlers = {
        ...currentHandlers,
        [clusterName]: { ...clusterHandlers, ...commandHandlers },
      };
    }

    return nextState;
  }

  /**
   * Remove a HAP characteristic instance or resolve one from its type without creating it.
   *
   * @param {object} service HAP service containing the characteristic.
   * @param {object|Function} characteristicOrType Existing characteristic or characteristic type.
   * @returns {boolean} `true` when a characteristic was removed.
   */
  removeCharacteristic(service, characteristicOrType) {
    let characteristic = undefined;

    // Accept either the instance returned by addCharacteristic() or a
    // characteristic constructor. Guard instanceof for runtimes without HAP.
    let isCharacteristicInstance =
      typeof this?.hap?.Characteristic === 'function' && characteristicOrType instanceof this.hap.Characteristic;

    // Removal requires both the HAP operation and the service's current list so a
    // type can be resolved without invoking a lookup that may mutate the service.
    if (typeof service?.removeCharacteristic !== 'function' || Array.isArray(service?.characteristics) !== true) {
      return false;
    }

    // Match instances by identity so a stale reference cannot target a replacement.
    if (isCharacteristicInstance === true) {
      if (service.characteristics.includes(characteristicOrType) === false) {
        return false;
      }
      characteristic = characteristicOrType;
    } else if (characteristicOrType !== undefined) {
      // Match by UUID instead of getCharacteristic(), because HAP may create an
      // optional characteristic as a side effect of that getter.
      characteristic = service.characteristics.find((entry) => entry?.UUID === characteristicOrType?.UUID);
    }

    // Report absence explicitly so callers can distinguish it from removal.
    if (characteristic === undefined) {
      return false;
    }

    // Delegate list and event cleanup to HAP, then confirm removal to the caller.
    service.removeCharacteristic(characteristic);
    return true;
  }

  /**
   * Queue a formatted setup detail; failed setup prints only warnings and errors.
   *
   * A recognised final `info`, `success`, `warn`, `error`, or `debug` argument
   * selects the log level and is not passed as a formatting value.
   *
   * @param {string} message Logger format string.
   * @param {...*} args Format values, optionally followed by a log-level string.
   * @returns {void}
   */
  postSetupDetail(message, ...args) {
    // Ignore invalid or empty messages so the deferred setup summary contains
    // only entries that can be passed safely to the configured logger.
    if (typeof message !== 'string' || message === '') {
      return;
    }

    // Details default to info. A recognised trailing level is control metadata,
    // not a message format argument, so remove it from the stored argument list.
    let levelKey = 'INFO';
    let lastArg = args.at(-1);

    if (typeof lastArg === 'string' && Object.hasOwn(LOG_LEVELS, lastArg.toUpperCase()) === true) {
      levelKey = lastArg.toUpperCase();
      args = args.slice(0, -1);
    }

    // Queue details so add() reports them together with the setup outcome.
    // Failed setup retains diagnostics and drops details that imply success.
    this.#postSetupDetails.push({
      level: LOG_LEVELS[levelKey], // 'info', 'debug', etc.
      message,
      args: args.length > 0 ? args : undefined,
    });
  }

  /**
   * Generate the stable UUID used to identify a device.
   *
   * @param {string} pluginName Homebridge plugin name.
   * @param {object} api Homebridge or HAP-NodeJS API exposing a UUID generator.
   * @param {string} serialNumber Device serial number.
   * @returns {string} Generated device UUID.
   * @throws {TypeError} When an identifier is empty or no runtime UUID can be generated.
   */
  static generateUUID(pluginName, api, serialNumber) {
    if (typeof pluginName !== 'string' || pluginName === '' || typeof serialNumber !== 'string' || serialNumber === '') {
      throw new TypeError('Unable to generate accessory UUID');
    }

    // Prefer HAP so enabling Matter cannot change an existing identity. Matter's
    // UUID API is its alias; direct HAP-NodeJS exposes the API at the root.
    let uuid = (api?.hap?.uuid ?? api?.matter?.uuid ?? api?.uuid)?.generate?.(
      pluginName + '_' + serialNumber.toUpperCase(),
    );
    if (typeof uuid !== 'string' || uuid === '') {
      throw new TypeError('Unable to generate accessory UUID');
    }
    return uuid;
  }

  /**
   * Remove characters that HomeKit does not accept at the start, middle, or end of a name.
   *
   * @param {*} name Candidate name. Non-string values are returned unchanged.
   * @returns {*} Sanitised name, `Unknown Device` for an empty sanitised string, or the original non-string value.
   */
  static makeValidHKName(name) {
    // Strip invalid characters to meet HomeKit naming requirements.
    // Ensure names start and end with a Unicode letter or number.
    // Allow letters, numbers, space like characters, apostrophes,
    // and common punctuation only in the middle of the string.
    // Use \p{Zs} instead of \p{Z} to avoid line/paragraph separators.
    // Home app validation rejects names ending in apostrophes,
    // including U+2019 (curly apostrophe).

    return typeof name === 'string'
      ? (name
          .replace(/[^\p{L}\p{N}\p{Zs}\u2019'&!._:;()\/,-]/gu, '')
          .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
          .trim() || 'Unknown Device')
      : name;
  }

  /**
   * Return the deterministic identity shared by this device's protocol representations.
   *
   * @returns {string|undefined} Device UUID, or `undefined` after permanent removal.
   */
  get uuid() {
    return this.#uuid;
  }

  /**
   * Overlay partial updates on current device data and detect semantic changes.
   *
   * @param {Partial<HomeKitDeviceData>} [deviceDataUpdates={}] Validated partial device data.
   * @returns {{merged: HomeKitDeviceData, changed: boolean}} Complete merged data and its change flag.
   * @private
   */
  #mergeDeviceData(deviceDataUpdates = {}) {
    let merged = { ...deviceDataUpdates };

    // Updated data may only contain selected fields, so merge with our internally stored
    // data to ensure we always end up with a complete deviceData object.
    Object.entries(this.deviceData).forEach(([key, value]) => {
      if (typeof merged[key] === 'undefined') {
        merged[key] = value;
      }
    });

    // Check updated device data with our internally stored data and flag if changes exist.
    // Compare the full merged view without replacing undefined with a colliding string sentinel.
    let changed = Object.keys(merged).some(
      (key) => isDeepStrictEqual(merged[key], this.deviceData[key]) === false,
    );

    return { merged, changed };
  }

  /**
   * Synchronise common metadata and declared persisted fields across active representations.
   *
   * @param {HomeKitDeviceData} deviceData Complete validated device data.
   * @returns {Promise<void>}
   * @private
   */
  async #updateAccessoryMetadata(deviceData) {
    // Synchronise common metadata across the available HAP and Matter representations.
    // The merged device data is fully validated before this method is called.
    if (deviceData.serialNumber.toUpperCase() !== this.deviceData.serialNumber?.toUpperCase()) {
      this?.log?.warn?.('Serial number on "%s" has changed', deviceData.description);
      this?.log?.warn?.('This may cause the device to become unresponsive in HomeKit or Matter');
    }

    // HAP stores common metadata as characteristics on AccessoryInformation.
    // Matter only devices have no HAP accessory, so no service is resolved.
    let informationService = this.accessory?.getService?.(this.hap.Service.AccessoryInformation);
    if (this.accessory !== undefined && informationService === undefined) {
      this?.log?.error?.('AccessoryInformation service not found on accessory for "%s"', this.deviceData.description);
    }

    // Each entry maps one validated device value to its HAP characteristic and
    // Matter descriptor property so both representations use the same source.
    let metadata = [
      [deviceData.description, this.hap?.Characteristic?.Name, 'displayName'],
      [deviceData.manufacturer, this.hap?.Characteristic?.Manufacturer, 'manufacturer'],
      [deviceData.model, this.hap?.Characteristic?.Model, 'model'],
      [deviceData.serialNumber, this.hap?.Characteristic?.SerialNumber, 'serialNumber'],
      [deviceData.softwareVersion, this.hap?.Characteristic?.FirmwareRevision, 'firmwareRevision'],
    ];

    // Matter descriptor changes are applied optimistically. Retain each original
    // property until the single batched cache update succeeds so only Matter can
    // be rolled back on failure; live HAP characteristic updates remain applied.
    let previous = new Map();

    for (let [value, characteristic, property] of metadata) {
      // HAP characteristic values update the live accessory immediately.
      if (informationService !== undefined && informationService.getCharacteristic(characteristic)?.value !== value) {
        informationService.updateCharacteristic(characteristic, value);
      }

      // The HAP accessory name is also held outside AccessoryInformation.
      if (property === 'displayName' && informationService !== undefined && this.accessory.displayName !== value) {
        this.accessory.displayName = value;
      }

      // Matter metadata lives directly on its cached accessory descriptor.
      if (
        typeof this.matterAccessory === 'object' &&
        this.matterAccessory !== null &&
        this.matterAccessory[property] !== value
      ) {
        previous.set(property, {
          exists: Object.hasOwn(this.matterAccessory, property),
          value: this.matterAccessory[property],
        });
        this.matterAccessory[property] = value;
      }
    }

    // FirmwareRevision supersedes the legacy HAP SoftwareRevision value.
    if (informationService?.testCharacteristic(this.hap.Characteristic.SoftwareRevision) === true) {
      this.removeCharacteristic(informationService, this.hap.Characteristic.SoftwareRevision);
    }

    // Keep declared device data in each available representation's owned context.
    // HAP persistence is handled by the surrounding cache snapshot; Matter joins
    // the pending metadata changes in the same updatePlatformAccessories() call.
    if (this.#persistedFields.length !== 0) {
      let persistedData = Object.fromEntries(
        this.#persistedFields
          .filter((field) => Object.hasOwn(deviceData, field))
          .map((field) => [field, deviceData[field]]),
      );
      if (
        this.accessory !== undefined &&
        isDeepStrictEqual(this.accessory?.context?.[this.constructor.PERSISTENCE_NAMESPACE], persistedData) === false
      ) {
        this.accessory.context ??= {};
        this.accessory.context[this.constructor.PERSISTENCE_NAMESPACE] = structuredClone(persistedData);
      }

      if (
        this.matterAccessory !== undefined &&
        isDeepStrictEqual(this.matterAccessory?.context?.[this.constructor.PERSISTENCE_NAMESPACE], persistedData) === false
      ) {
        previous.set('context', {
          exists: Object.hasOwn(this.matterAccessory, 'context'),
          value: structuredClone(this.matterAccessory.context),
        });
        this.matterAccessory.context ??= {};
        this.matterAccessory.context[this.constructor.PERSISTENCE_NAMESPACE] = structuredClone(persistedData);
      }
    }

    // Persist all changed Matter metadata and context in one update after applying it.
    if (previous.size !== 0 && typeof this.matter?.updatePlatformAccessories === 'function') {
      try {
        await this.matter.updatePlatformAccessories([this.matterAccessory]);
      } catch (error) {
        // Restore the last cached representation so a later update can retry.
        previous.forEach((entry, key) => {
          if (entry.exists === true) {
            this.matterAccessory[key] = entry.value;
          } else {
            delete this.matterAccessory[key];
          }
        });
        this?.log?.warn?.(
          'Failed to update Matter accessory metadata for "%s": %s',
          deviceData.description,
          String(error?.stack || error),
        );
      }
    }
  }

  /**
   * Validate core metadata and standalone HAP pairing fields.
   *
   * @param {Partial<HomeKitDeviceData>} [deviceData={}] Device data to validate.
   * @param {boolean} [strict=false] Require a complete record even when only some core fields are present.
   * @returns {boolean} Whether the supplied data satisfies the applicable contract.
   * @private
   */
  #validDeviceData(deviceData = {}, strict = false) {
    if (
      deviceData === null || // Must not be null
      typeof deviceData !== 'object' || // Must be an object
      deviceData.constructor !== Object // Must be a plain JSON object
    ) {
      return false;
    }

    let keys = ['serialNumber', 'softwareVersion', 'description', 'model', 'manufacturer'];
    // Strict callers require a complete record. A payload containing every core
    // field is also treated as complete; otherwise it is validated as a partial
    // update and only supplied fields are checked.
    let isFull = strict === true || keys.every((key) => deviceData[key] !== undefined);

    // Full records require every field; partial records validate supplied fields.
    for (let key of keys) {
      if (
        (isFull === true || deviceData[key] !== undefined) &&
        (typeof deviceData[key] !== 'string' || deviceData[key] === '')
      ) {
        return false;
      }
    }

    // Standalone devices also require valid pairing details in full records.
    if (this.#platform === undefined) {
      if (
        (isFull === true || deviceData.hkPairingCode !== undefined) &&
        (typeof deviceData.hkPairingCode !== 'string' ||
          (HomeKitDevice.HK_PIN_3_2_3.test(deviceData.hkPairingCode) === false &&
            HomeKitDevice.HK_PIN_4_4.test(deviceData.hkPairingCode) === false))
      ) {
        return false;
      }

      if (
        (isFull === true || deviceData.hkUsername !== undefined) &&
        (typeof deviceData.hkUsername !== 'string' || HomeKitDevice.MAC_ADDR.test(deviceData.hkUsername) === false)
      ) {
        return false;
      }
    }

    return true;
  }
}
