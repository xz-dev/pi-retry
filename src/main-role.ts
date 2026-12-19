/**
 * Process-local main-agent role election for pi-retry.
 * Member processes and child sessions cannot become main; detaching main never promotes survivors.
 */

const SUBAGENT_CHILD_ENV = "PI_SUBAGENT_CHILD";
const WATCHDOG_ROOT_PID_ENV = "PI_CONTINUE_WATCHDOG_ROOT_PID";

export interface MainRoleAttachmentInput {
  readonly instance: object;
  readonly sessionId: string;
  readonly sessionFile?: string;
  readonly parentSession?: string;
  readonly hasUI: boolean;
}

export interface MainRoleHooks {
  acquire(): void;
  clear(): void;
}

export interface MainRoleAttachment {
  readonly id: number;
  readonly sessionId: string;
  readonly hasUI: boolean;
  readonly sessionFile?: string;
  readonly parentSession?: string;
}

export interface MainRoleSnapshot {
  readonly main: {
    readonly attachmentId: number;
    readonly sessionId: string;
    readonly hasUI: boolean;
    readonly generation: number;
  } | null;
  readonly attachmentCount: number;
  readonly eligibleCount: number;
}

export interface MainRoleHub {
  readonly snapshot: MainRoleSnapshot;
  attach(input: MainRoleAttachmentInput, hooks: MainRoleHooks): MainRoleAttachment;
  detach(attachment: MainRoleAttachment): void;
  isCurrentMain(attachment: MainRoleAttachment): boolean;
}

interface AttachmentRecord {
  readonly instance: object;
  readonly attachment: MainRoleAttachment;
  readonly hooks: MainRoleHooks;
  readonly order: number;
  readonly sessionFileKey?: string;
  readonly parentSession?: string;
}

export interface MainRoleHubOptions {
  /** Process environment consulted for host/member role; defaults to process.env. */
  readonly env?: NodeJS.ProcessEnv;
}

function fileKey(file: string | undefined): string | undefined {
  if (!file) return undefined;
  return process.platform === "win32" ? file.toLowerCase() : file;
}

function isProcessMember(env: NodeJS.ProcessEnv): boolean {
  const rootPid = env[WATCHDOG_ROOT_PID_ENV];
  if (rootPid !== undefined && rootPid !== String(process.pid)) return true;
  return env[SUBAGENT_CHILD_ENV] === "1";
}

class ProcessMainRoleHub implements MainRoleHub {
  private readonly byInstance = new WeakMap<object, AttachmentRecord>();
  private readonly byId = new Map<number, AttachmentRecord>();
  private readonly env: NodeJS.ProcessEnv | undefined;
  private nextId = 1;
  private nextOrder = 1;
  private nextGeneration = 1;
  private main: { record: AttachmentRecord; generation: number } | undefined;

  constructor(options: MainRoleHubOptions = {}) {
    this.env = options.env;
  }

  get snapshot(): MainRoleSnapshot {
    return {
      main: this.main === undefined
        ? null
        : {
          attachmentId: this.main.record.attachment.id,
          sessionId: this.main.record.attachment.sessionId,
          hasUI: this.main.record.attachment.hasUI,
          generation: this.main.generation,
        },
      attachmentCount: this.byId.size,
      eligibleCount: [...this.byId.values()].filter((record) => this.isEligible(record)).length,
    };
  }

  attach(input: MainRoleAttachmentInput, hooks: MainRoleHooks): MainRoleAttachment {
    const existing = this.byInstance.get(input.instance);
    if (existing !== undefined) return existing.attachment;
    const attachment: MainRoleAttachment = {
      id: this.nextId++,
      sessionId: input.sessionId,
      hasUI: input.hasUI,
      sessionFile: input.sessionFile,
      parentSession: input.parentSession,
    };
    const record: AttachmentRecord = {
      instance: input.instance,
      attachment,
      hooks,
      order: this.nextOrder++,
      sessionFileKey: fileKey(input.sessionFile),
      parentSession: input.parentSession,
    };
    this.byInstance.set(input.instance, record);
    this.byId.set(attachment.id, record);
    if (this.main !== undefined && !this.isEligible(this.main.record)) {
      const old = this.main.record;
      this.main = undefined;
      old.hooks.clear();
    }
    if (!this.isEligible(record)) return attachment;
    if (this.main === undefined) {
      this.claim(record);
      return attachment;
    }
    if (record.attachment.hasUI && !this.main.record.attachment.hasUI) {
      const old = this.main.record;
      this.main = undefined;
      old.hooks.clear();
      this.claim(record);
    }
    return attachment;
  }

  detach(attachment: MainRoleAttachment): void {
    const record = this.byId.get(attachment.id);
    if (record?.attachment !== attachment) return;
    if (this.main?.record === record) {
      this.main = undefined;
      record.hooks.clear();
    }
    this.byId.delete(attachment.id);
    this.byInstance.delete(record.instance);
    // Deliberately do not promote a surviving attachment; a new main starts a fresh claim.
  }

  isCurrentMain(attachment: MainRoleAttachment): boolean {
    return this.main?.record.attachment === attachment && this.byId.has(attachment.id);
  }

  private claim(record: AttachmentRecord): void {
    this.main = { record, generation: this.nextGeneration++ };
    record.hooks.acquire();
  }

  private isEligible(record: AttachmentRecord): boolean {
    if (isProcessMember(this.env ?? process.env)) return false;
    const parentSession = record.parentSession;
    if (!parentSession) return true;
    const parentKey = fileKey(parentSession);
    if (parentKey === undefined) return true;
    for (const other of this.byId.values()) {
      if (other !== record && other.sessionFileKey === parentKey) return false;
    }
    return true;
  }
}

export function createMainRoleHub(options: MainRoleHubOptions = {}): MainRoleHub {
  return new ProcessMainRoleHub(options);
}

const PROCESS_MAIN_ROLE_SYMBOL = Symbol.for("pi-retry:main-role-hub:v1");

type Host = typeof globalThis & {
  [PROCESS_MAIN_ROLE_SYMBOL]?: MainRoleHub;
};

export function getProcessMainRoleHub(): MainRoleHub {
  const host = globalThis as Host;
  host[PROCESS_MAIN_ROLE_SYMBOL] ??= createMainRoleHub();
  return host[PROCESS_MAIN_ROLE_SYMBOL];
}
