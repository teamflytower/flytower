import { z } from 'zod'
import { ServerName } from './names.ts'

const Port = z.number().int().min(1024).max(65535)

/** A plain file or folder name: no leading dot or hyphen, nothing the shell would expand. */
const SEGMENT = '[A-Za-z0-9_+][A-Za-z0-9._+-]*'
/** A server's start line after the JVM's flags; the agent checks it the same way. */
const Launch = z
  .string()
  .max(200)
  .regex(new RegExp(`^(-jar ${SEGMENT}\\.jar|@libraries/(${SEGMENT}/)+unix_args\\.txt)$`))

/**
/**
 * One argument for a loader's installer: plain words, options and relative paths, nothing that
 * leaves the install folder. The agent checks it the same way.
 */
const InstallArg = z
  .string()
  .min(1)
  .max(200)
  .regex(/^(?!(.*=)?\/)(?!(.*[/=])?\.\.(\/|$))[A-Za-z0-9._+=:/@-]+$/)

/**
 * Every operation the agent will perform. The agent refuses anything not listed here,
 * so this list is the whole of the panel's root access.
 */
const SshState = z.object({
  /** True if any firewall rule lets SSH in. */
  open: z.boolean(),
  ports: z.array(z.number().int()),
  /** When a temporary opening ends, as an ISO time. */
  closesAt: z.string().nullable(),
  /** False if ufw is inactive, in which case nothing can be closed. */
  firewall: z.boolean(),
})

const Version = z.string().regex(/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/, 'not a release version')

/** A test build's tag: a pull request's (`pr-<number>`) or a nightly's (`nightly-<YYYY-MM-DD>`). */
export const BuildTag = z
  .string()
  .regex(
    /^(pr-[1-9]\d{0,5}|nightly-\d{4}-\d{2}-\d{2})$/,
    'build must be pr-<number> or nightly-<YYYY-MM-DD>',
  )

/** The test build running, if one is. */
export const ExperimentState = z
  .object({
    build: BuildTag,
    version: z.string(),
    /** The version running when the database was copied; null if there's no copy (installed by hand). */
    from: z.string().nullable(),
    /** When the copy was made. */
    since: z.string().nullable(),
  })
  .strict()

export const UpdateRecord = z.object({
  state: z.enum(['running', 'succeeded', 'rolled-back', 'failed']),
  from: z.string(),
  to: z.string(),
  /** Why it rolled back or failed. */
  reason: z.string().nullable(),
  at: z.string(),
  manual: z.boolean(),
})

/** Bytes in each part of a server's space, matching the panel's groups. */
const ServerDiskGroups = z.object({
  world: z.number().int().min(0),
  logs: z.number().int().min(0),
  content: z.number().int().min(0),
  map: z.number().int().min(0),
  backups: z.number().int().min(0),
  exports: z.number().int().min(0),
  other: z.number().int().min(0),
})

const Bytes = z.number().int().min(0)

/** A server's state, as `service.status` gives it and `service.events` sends it. */
const ServiceStatus = z.object({
  active: z.enum(['active', 'inactive', 'activating', 'deactivating', 'failed', 'unknown']),
  since: z.string().nullable(),
  /**
   * How the last run ended, as systemd's `Result`: `success`, `exit-code`, `signal`,
   * `core-dump`, `oom-kill`, `timeout`, `watchdog` or `start-limit-hit`. Optional because
   * agents before 1.1 don't send it, nor the fields below.
   */
  result: z.string().nullable().optional(),
  /** Automatic restarts since the last explicit start (`NRestarts`). */
  restarts: z.number().int().nullable().optional(),
  /** How the main process last ended: by exiting, by a signal, or by a signal with a core dump. */
  exitKind: z.enum(['exited', 'killed', 'dumped']).nullable().optional(),
  /** The exit code, or the signal number when it was killed. */
  exitStatus: z.number().int().nullable().optional(),
})

/** One installed build of Java. */
const JavaBuild = z.object({ major: z.number().int(), version: z.string() })

/** A profile's id (#423): it becomes the recording's file name, so letters and digits only. */
export const ProfileId = z.string().regex(/^[a-z0-9]{8,32}$/)

export const verbs = {
  ping: {
    params: z.object({}).strict(),
    result: z.object({
      agentVersion: z.string(),
      protocol: z.number().int(),
      /** Set when the agent can't reach systemd, saying why (D-Bus missing, say). */
      systemdError: z.string().optional(),
    }),
  },
  /**
   * Which agent is running and what it can do. The panel asks once per connection to the
   * agent; an agent that doesn't know this verb speaks protocol 1 only.
   */
  'agent.hello': {
    params: z.object({}).strict(),
    result: z.object({
      kind: z.enum(['rust', 'bun']),
      version: z.string(),
      protocols: z.array(z.number().int()),
      /** The subscription verbs this agent will start. */
      subscriptions: z.array(z.string()),
    }),
  },
  'service.status': {
    params: z.object({ server: ServerName }).strict(),
    result: ServiceStatus,
  },
  /** CPU time and memory systemd has counted for each server, for the metrics history. */
  'service.usage': {
    params: z.object({ servers: z.array(ServerName).max(100) }).strict(),
    result: z.object({
      usage: z.record(
        z.string(),
        z.object({
          active: z.boolean(),
          /** Total CPU time used since the server started, in nanoseconds. */
          cpuNs: z.number().nullable(),
          memoryBytes: z.number().nullable(),
        }),
      ),
    }),
  },
  /**
   * Waits until a server changes state (systemd says so), or `timeoutMs` passes, so
   * the panel hears about crashes without polling. Pass back `cursor` as `after`. `servers`
   * is what comes back as changed when the agent can't tell, such as on the first call.
   * `following` is false when the agent can't follow systemd; then poll instead.
   */
  'service.wait': {
    params: z
      .object({
        servers: z.array(ServerName).max(100),
        after: z.string().max(64).nullable(),
        timeoutMs: z.number().int().min(1000).max(300_000),
      })
      .strict(),
    result: z.object({
      cursor: z.string(),
      changed: z.array(z.string()),
      following: z.boolean(),
    }),
  },
  'service.start': { params: z.object({ server: ServerName }).strict(), result: z.object({}) },
  'service.stop': { params: z.object({ server: ServerName }).strict(), result: z.object({}) },
  'service.restart': { params: z.object({ server: ServerName }).strict(), result: z.object({}) },
  'runtime.install': {
    params: z
      .object({ vendor: z.literal('temurin'), major: z.number().int().min(8).max(99) })
      .strict(),
    result: z.object({ javaHome: z.string(), version: z.string(), alreadyInstalled: z.boolean() }),
  },
  /**
   * Installs Adoptium's newest build of a major beside the current one and points every server
   * on that major at it. Nothing stops: each server switches at its next start. Then removes
   * builds nothing uses any more.
   */
  'runtime.update': {
    params: z
      .object({ vendor: z.literal('temurin'), major: z.number().int().min(8).max(99) })
      .strict(),
    result: z.object({
      javaHome: z.string(),
      version: z.string(),
      /** The build it replaced; null when it was already the newest. */
      previous: z.string().nullable(),
      updated: z.boolean(),
      /** Servers now pointed at the new build, used from their next start. */
      servers: z.array(z.string()),
      removed: z.array(JavaBuild),
    }),
  },
  /**
   * Removes Java builds that aren't the newest of their major, that no server's env file names
   * and that nothing runs from, and says which build each running server started on.
   */
  'runtime.prune': {
    params: z.object({}).strict(),
    result: z.object({ removed: z.array(JavaBuild), running: z.record(z.string(), JavaBuild) }),
  },
  'server.create': {
    params: z
      .object({
        name: ServerName,
        port: Port,
        memoryMb: z.number().int().min(512).max(262144),
        javaMajor: z.number().int().min(8).max(99),
      })
      .strict(),
    result: z.object({ directory: z.string(), user: z.string(), unit: z.string() }),
  },
  'server.configure': {
    params: z
      .object({
        name: ServerName,
        memoryMb: z.number().int().min(512).max(262144).optional(),
        port: Port.optional(),
        /** Switches the server to another installed Java (runtime.install first). */
        javaMajor: z.number().int().min(8).max(99).optional(),
        /**
         * How the server starts after the JVM's flags: `-jar <file>.jar` (the default is
         * `-jar server.jar`), or a loader's `@libraries/<path>/unix_args.txt` argument file.
         */
        launch: Launch.optional(),
        /**
         * Whether the server loads flytower-probe from its next start. The agent builds the
         * flag from its own paths, and leaves it off if the release has no probe.
         */
        probe: z.boolean().optional(),
      })
      .strict()
      .refine(
        (p) =>
          p.memoryMb !== undefined ||
          p.port !== undefined ||
          p.javaMajor !== undefined ||
          p.launch !== undefined ||
          p.probe !== undefined,
        'nothing to change',
      ),
    result: z.object({}),
  },
  /**
   * Gives the panel's group read and write on everything in a server folder. Minecraft
   * writes some files (level.dat) through 0600 temporary files, which the panel then can't
   * back up or edit.
   */
  'server.permissions': {
    params: z.object({ name: ServerName }).strict(),
    result: z.object({}),
  },
  'ssh.status': { params: z.object({}).strict(), result: SshState },
  /**
   * Opens or closes SSH in the firewall. `minutes` opens it for that long; the agent closes
   * it again itself, even across restarts.
   */
  'ssh.set': {
    params: z
      .object({ open: z.boolean(), minutes: z.number().int().min(1).max(1440).optional() })
      .strict()
      .refine((p) => p.open || p.minutes === undefined, 'minutes only applies when opening'),
    result: SshState,
  },
  /** Installed Flytower releases and the last update. */
  'update.status': {
    params: z.object({}).strict(),
    result: z.object({
      current: z.string(),
      releases: z.array(z.string()),
      last: UpdateRecord.nullable(),
      /** Missing from agents before 1.6.0. */
      experiment: ExperimentState.nullable().optional(),
    }),
  },
  /**
   * Downloads a release from Flytower's own GitHub releases (never another address), checks
   * its signature and hash, and hands over to the updater, which restarts the panel and
   * agent and rolls back by itself if the new version isn't healthy.
   */
  'update.install': {
    params: z.object({ version: Version }).strict(),
    result: z.object({ started: z.literal(true) }),
  },
  /** Switches back to another release already installed, through the same updater. */
  'update.rollback': {
    params: z.object({ version: Version }).strict(),
    result: z.object({ started: z.literal(true) }),
  },
  /**
   * Installs a test build (a pull request's or a nightly) from its own tag, signed with the
   * test-build key. The panel's database is copied first, or the copy put back when moving from
   * one test build to another (a newer nightly while on a nightly keeps it).
   */
  'update.try': {
    params: z.object({ build: BuildTag }).strict(),
    result: z.object({ started: z.literal(true) }),
  },
  /**
   * Goes back from a test build to a release, putting the database copy back first. The release
   * may be older than the test build, but not older than the release that ran before it.
   */
  'update.leave': {
    params: z.object({ version: Version }).strict(),
    result: z.object({ started: z.literal(true) }),
  },
  'server.delete': {
    params: z.object({ name: ServerName }).strict(),
    result: z.object({ archivedTo: z.string().nullable() }),
  },
  /**
   * Where the disk has gone, measured as root from a fixed list of places: each server named
   * (its folder by group, its backups, exports and web map) and, with `system`, the shared
   * imports and archive and the rest of the machine. Never takes a path. Only places on the
   * same filesystem as the servers count.
   */
  'disk.usage': {
    params: z.object({ servers: z.array(ServerName).max(100), system: z.boolean() }).strict(),
    result: z.object({
      servers: z.record(z.string(), z.object({ groups: ServerDiskGroups, unreadable: Bytes })),
      shared: z.object({ imports: Bytes, archive: Bytes, unreadable: Bytes }).nullable(),
      system: z
        .object({
          /** Java runtimes Flytower installed. */
          java: Bytes,
          /** Flytower's releases, config and data, other than what belongs to servers. */
          flytower: Bytes,
          /** The systemd journal and /var/log. */
          logs: Bytes,
          /** The apt cache, /tmp and /var/tmp. */
          temp: Bytes,
          unreadable: Bytes,
          /** What the clean-up verbs could free: the journal, apt's cache, old releases. */
          journal: Bytes,
          aptCache: Bytes,
          oldReleases: Bytes,
        })
        .nullable(),
    }),
  },
  /** Shrinks the systemd journal to at most `maxMb`. */
  'disk.vacuum-journal': {
    params: z.object({ maxMb: z.number().int().min(16).max(100_000) }).strict(),
    result: z.object({ freedBytes: Bytes }),
  },
  /** Empties apt's download cache (`apt-get clean`). */
  'disk.clean-apt': {
    params: z.object({}).strict(),
    result: z.object({ freedBytes: Bytes }),
  },
  /**
   * Removes Flytower releases other than the running one and the one to go back to, with
   * their leftover downloads and database copies.
   */
  'disk.prune-flytower': {
    params: z.object({}).strict(),
    result: z.object({ freedBytes: Bytes, removed: z.array(z.string()) }),
  },
  /**
   * Opens or closes a server's own port in the firewall. A server reached through the
   * hostname router has no public port of its own.
   */
  'server.expose': {
    params: z.object({ name: ServerName, port: Port, public: z.boolean() }).strict(),
    result: z.object({}),
  },
  /**
   * Starts the hostname router (flytower-router) from the current release, listening on
   * `port`, and opens that port in the firewall. Rust agent only.
   */
  'router.enable': {
    params: z.object({ port: Port }).strict(),
    result: z.object({}),
  },
  /** Stops the hostname router and closes its port. Its kept routes stay on disk. */
  'router.disable': {
    params: z.object({}).strict(),
    result: z.object({}),
  },
  /**
   * The last `lines` lines the panel's and the agent's own units wrote to the systemd journal,
   * oldest first, for a report's diagnostics. Never another unit's. A line over 2,000
   * characters is cut. The panel scrubs them before anyone sees them.
   */
  'journal.tail': {
    params: z.object({ lines: z.number().int().min(1).max(500) }).strict(),
    result: z.object({ lines: z.array(z.string()).max(500) }),
  },
  /**
   * Runs a loader's installer (NeoForge, Quilt) once, as the server's own user in a sandbox
   * like the server's, with the server's Java: `java -jar installer.jar <args>` inside
   * `<server>/.flytower-staging/install`, which the panel has made and put the checked
   * installer in. Only that folder is writable. `output` is the end of what it printed.
   * `javaMajor` picks an installed Java other than the server's, for a change of version.
   */
  'server.install': {
    params: z
      .object({
        name: ServerName,
        args: z.array(InstallArg).min(1).max(16),
        javaMajor: z.number().int().min(8).max(99).optional(),
      })
      .strict(),
    result: z.object({ output: z.string().max(8000) }),
  },
  /**
   * Asks a server's flytower-probe to record a profile with Java Flight Recorder for `seconds`
   * (#423). The probe writes `.flytower-profiles/<id>.jfr` and a summary, `<id>.json`, in the
   * server's folder, and says how it's going through `probe.follow` (`type: profile`). `id`
   * becomes those file names. `not_found` when the probe isn't connected.
   */
  'profile.start': {
    params: z
      .object({ server: ServerName, id: ProfileId, seconds: z.number().int().min(10).max(600) })
      .strict(),
    result: z.object({}).strict(),
  },
  /** Ends a recording early; the probe saves what it has. */
  'profile.stop': {
    params: z.object({ server: ServerName, id: ProfileId }).strict(),
    result: z.object({}).strict(),
  },
} as const

export type Verb = keyof typeof verbs
export type Params<V extends Verb> = z.infer<(typeof verbs)[V]['params']>
export type Result<V extends Verb> = z.infer<(typeof verbs)[V]['result']>
export const verbNames = Object.keys(verbs) as Verb[]

/**
 * Every subscription the agent offers (protocol 2): `params` opens one, `result` is the answer
 * to the subscribe, and each `event` frame carries an `event`. Like `verbs`, this list is the
 * whole of what the panel can follow. `agent.hello` says which ones a running agent offers.
 */
const LogLines = z.array(z.string()).min(1)

/** A time or count the probe reports: never negative, never absurd. */
const Figure = z.number().min(0).lt(1e9)
const ShortText = (max: number) =>
  z
    .string()
    .max(max)
    // oxlint-disable-next-line no-control-regex
    .regex(/^[^\u0000-\u001f\u007f]*$/)
/** One window's tick figures: ticks, ticks per second, and tick times in milliseconds. */
const ProbeWindow = z
  .object({
    ticks: z.number().int().min(0),
    tps: Figure,
    mean: Figure,
    min: Figure,
    median: Figure,
    p95: Figure,
    p99: Figure,
    max: Figure,
  })
  .strict()
export const ProbeSummary = z
  .object({
    type: z.literal('summary'),
    probe: ShortText(40),
    uptime: z.number().int().min(0),
    /** Each hook: `ok`, `waiting` (its class isn't loaded yet), or why it isn't in place. */
    hooks: z.record(ShortText(20), ShortText(200)),
    windows: z.object({ '10s': ProbeWindow, '1m': ProbeWindow, '5m': ProbeWindow }).strict(),
    worlds: z.array(z.object({ name: ShortText(100), '1m': ProbeWindow }).strict()).max(64),
    heap: z.object({ usedMb: z.number().int().min(0), maxMb: z.number().int().min(0) }).strict(),
    /** Collections since the last summary. */
    gc: z.object({ pauses: z.number().int().min(0), pauseMs: Figure }).strict(),
  })
  .strict()
export const ProbeSpike = z
  .object({
    type: z.literal('spike'),
    ms: Figure,
    /** How much of the tick was garbage collection pauses. */
    gcMs: Figure,
    /** How long ago it ended, in milliseconds. */
    ago: z.number().int().min(0),
    /** The world whose own tick took longest within it, and how long that took. */
    world: ShortText(100).optional(),
    worldMs: Figure.optional(),
  })
  .strict()

/** Each step of a recording, as the profiler sends it. */
export const ProbeProfile = z
  .object({
    type: z.literal('profile'),
    id: ProfileId,
    state: z.enum(['recording', 'saving', 'done', 'failed']),
    /** Why it failed. */
    error: ShortText(200).optional(),
  })
  .strict()

/** Every two seconds while recording: the server thread so far, and what ran on it. */
export const ProbeProfileLive = z
  .object({
    type: z.literal('profileLive'),
    id: ProfileId,
    /** Seconds since it started. */
    seconds: z.number().int().min(0),
    /** Samples of the server thread. */
    samples: z.number().int().min(0),
    ticks: z
      .object({
        count: z.number().int().min(0),
        meanMs: Figure,
        maxMs: Figure,
        /** Ticks over 50 ms. */
        slow: z.number().int().min(0),
        /** The mean and longest tick since the last report. */
        recentMs: Figure,
        recentMaxMs: Figure,
      })
      .strict(),
    sources: z
      .array(
        z
          .object({
            name: ShortText(100),
            kind: ShortText(20),
            /** Percent of samples it was anywhere on the stack. */
            stack: z.number().min(0).max(100),
            /** Percent of samples it was running itself. */
            self: z.number().min(0).max(100),
          })
          .strict(),
      )
      .max(10),
  })
  .strict()

export const subscriptions = {
  /**
   * A server's `logs/latest.log`, line by line, through inotify. First the last `seedBytes`
   * of it as `seed` events (whole lines only), then each new batch of lines as a `lines`
   * event. Follows Minecraft rotating the log and a server that hasn't made one yet. A line
   * over 64 KB is cut. With `crashes`, each new file in `crash-reports/` comes as a `crash`
   * event with its path in the server's folder. Ends (`finished`) if the server is deleted.
   */
  'log.follow': {
    params: z
      .object({
        server: ServerName,
        seedBytes: z.number().int().min(0).max(1_048_576),
        crashes: z.boolean().optional(),
      })
      .strict(),
    result: z.object({}),
    event: z.union([
      z.object({ seed: LogLines }).strict(),
      z.object({ lines: LogLines }).strict(),
      z.object({ crash: z.string() }).strict(),
    ]),
  },
  /**
   * Each server's state, then `{server, status}` whenever one changes, from systemd's
   * journal (no polling). A burst of changes settles for a moment and each server is sent
   * once, only if its state really changed. To change which servers, cancel and subscribe
   * again. Offered only when the agent can follow the journal; otherwise use `service.wait`.
   */
  'service.events': {
    params: z.object({ servers: z.array(ServerName).max(100) }).strict(),
    result: z.object({ states: z.record(z.string(), ServiceStatus) }),
    event: z.object({ server: ServerName, status: ServiceStatus }),
  },
  /**
   * A server's flytower-probe (#421): a summary of its tick times every ten seconds, each
   * tick over 100 ms as it happens, each step of a profile (`profile.start`), and what a recording has seen so far. The agent listens on a socket only that server's user can
   * reach; the probe connects whenever the server starts, so one subscription covers every
   * start. Reports are checked and passed on; nothing comes while the server is stopped.
   */
  'probe.follow': {
    params: z.object({ server: ServerName }).strict(),
    result: z.object({}),
    event: z.discriminatedUnion('type', [ProbeSummary, ProbeSpike, ProbeProfile, ProbeProfileLive]),
  },
  /** Counts from 1 to `count`. Only test builds of the Rust agent offer it. */
  'testing.ticks': {
    params: z
      .object({
        count: z.number().int().min(1).max(100_000),
        intervalMs: z.number().int().min(0).max(60_000),
      })
      .strict(),
    result: z.object({}),
    event: z.object({ n: z.number().int().min(1) }),
  },
} as const

export type Subscription = keyof typeof subscriptions
export type SubParams<S extends Subscription> = z.infer<(typeof subscriptions)[S]['params']>
export type SubResult<S extends Subscription> = z.infer<(typeof subscriptions)[S]['result']>
export type SubEvent<S extends Subscription> = z.infer<(typeof subscriptions)[S]['event']>
export const subscriptionNames = Object.keys(subscriptions) as Subscription[]
