export type SessionPhase = 'loading' | 'menu' | 'playing' | 'paused' | 'finished' | 'disposed';

/** Call ready after loading, gate simulation on playing and keep rendering when paused.
 *  Losing window focus pauses gameplay. Resume always requires an explicit action. */
export class GameSession {
  constructor(options?: {
    events?: (EventTarget & { document?: EventTarget & { hidden: boolean } }) | null;
    onChange?: (phase: SessionPhase, previous: SessionPhase) => void;
  });
  readonly phase: SessionPhase;
  readonly playing: boolean;
  ready(): boolean;
  start(): boolean;
  restart(): boolean;
  pause(): boolean;
  resume(): boolean;
  finish(): boolean;
  menu(): boolean;
  dispose(): void;
}
