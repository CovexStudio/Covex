// Types for the covex object injected into the Code preview.
// The editor uses these for autocomplete. The iframe never signs.

export interface CovexLock {
  id: string;
  name?: string;
  address?: string;
  scriptHash?: string;
  [key: string]: unknown;
}

export interface CovexEntryArg {
  name: string;
  type?: string;
}

export interface CovexEntry {
  name: string;
  args: CovexEntryArg[];
  opcodes?: string[];
}

export interface CovexRequestItem {
  lockId: string;
  entry: string;
  args?: Record<string, string | number | boolean>;
}

export interface CovexRequestResult {
  accepted: boolean;
  signed: false;
  sent: false;
  count: number;
}

export interface CovexElement {}

export interface CovexSdk {
  /** Resolves once Studio has sent the first lock list. */
  ready: Promise<void>;
  /** Every covenant attached to the page. There is no cap. */
  locks(): Promise<CovexLock[]>;
  /** Entry names, argument types, and opcodes for one lock. */
  entries(lockId: string): Promise<CovexEntry[]>;
  /** State and coin values from the parent's existing read path. */
  read(lockId: string): Promise<unknown>;
  /**
   * Hand a single request, or a combined list, to Studio. The visitor
   * approves in Covex Wallet. This never signs and never sends KAS.
   */
  request(spec: CovexRequestItem | CovexRequestItem[]): Promise<CovexRequestResult>;
  /** Subscribe to state updates from Studio. Returns an unsubscribe function. */
  on(event: 'state', fn: (data: unknown) => void): () => void;
  /** JSX factory. JSX and TSX compile to covex.h calls. */
  h(tag: string | ((props: Record<string, unknown>) => CovexElement), props?: Record<string, unknown> | null, ...children: unknown[]): CovexElement;
  Fragment: string;
}

declare const covex: CovexSdk;

export as namespace covexSdk;
export {};

declare global {
  const covex: CovexSdk;

  namespace JSX {
    type Element = CovexElement;
    interface IntrinsicElements {
      [elemName: string]: Record<string, unknown>;
    }
  }
}
