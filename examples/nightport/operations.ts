// Economic decisions belong to the port. The traffic system owns positions and voyages.
export interface Ledger {
  credits: number;
  level: number;
  closed: boolean;
  settled: number;
  awayDeliveries: number;
  contracts: number;
  contract: null | { loaded: number; deadline: number; detoursAtStart: number };
}

export const newPort = (): Ledger => ({
  credits: 80,
  level: 1,
  closed: false,
  settled: 0,
  awayDeliveries: 0,
  contracts: 0,
  contract: null,
});

export const upgradeCost = (port: Ledger) => (port.level < 4 ? 80 * port.level ** 2 : 0);
export function upgrade(port: Ledger) {
  const cost = upgradeCost(port);
  if (!cost) return 'CRANE AT MAX';
  if (port.credits < cost) return 'NEED ' + cost + ' CR';
  port.credits -= cost;
  port.level++;
  return 'CRANE LV ' + port.level + ' / ' + port.level * 4 + ' CR PER LOAD';
}

interface Sailing {
  tick: number;
  deliveries: number;
  detours: number;
}
export function book(port: Ledger, fleet: Sailing) {
  if (port.contract) return 'FINISH ACTIVE JOB';
  if (port.credits < 40) return 'NEED 40 CR';
  port.credits -= 40;
  port.contract = { loaded: 0, detoursAtStart: fleet.detours, deadline: fleet.tick + 1200 };
  return 'JOB / DIVERT AND SHIP 8';
}

// The ledger cursor and the fleet snapshot are committed together. Reloading the
// exact delivery tick or seeing the same report twice must never pay twice.
export function settle(port: Ledger, fleet: Sailing, inPort: boolean) {
  const delta = fleet.deliveries - port.settled;
  if (!Number.isSafeInteger(delta) || delta < 0) throw Error('Invalid voyage checkpoint');
  if (!inPort) port.awayDeliveries += delta;
  port.credits += delta * port.level * 4;
  port.settled = fleet.deliveries;
  const job = port.contract;
  if (!job) return;
  job.loaded += delta;
  if (fleet.tick <= job.deadline && job.loaded >= 8 && fleet.detours > job.detoursAtStart) {
    port.contract = null;
    port.contracts++;
    port.credits += 180;
    return 'JOB COMPLETE / +180 CR';
  }
  if (fleet.tick >= job.deadline) {
    port.contract = null;
    return 'JOB EXPIRED';
  }
}
