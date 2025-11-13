import { describe, it, expect, beforeEach } from "vitest";
import { stringAsciiCV, uintCV, principalCV, listCV, tupleCV, optionalCV, noneCV } from "@stacks/transactions";

const ERR_NOT_AUTHORIZED = 100;
const ERR_INVALID_AMOUNT = 101;
const ERR_INVALID_RECIPIENT = 102;
const ERR_INVALID_VESTING_SCHEDULE = 103;
const ERR_RECIPIENT_INELIGIBLE = 104;
const ERR_INSUFFICIENT_BALANCE = 105;
const ERR_CONTRACT_PAUSED = 106;
const ERR_INVALID_UNLOCK_TIME = 107;
const ERR_VESTING_ALREADY_CLAIMED = 108;
const ERR_BATCH_EXCEEDED_LIMIT = 109;
const ERR_INVALID_BATCH_RECIPIENT = 110;
const ERR_ORACLE_FAILURE = 111;
const ERR_AUDIT_LOG_FAILED = 112;

interface Disbursement {
  amount: number;
  disbursedAt: number;
  issuer: string;
  vestingSchedule: { unlockTime: number; amount: number }[] | null;
  claimed: boolean;
}

interface BatchLog {
  batchId: number;
  totalAmount: number;
  recipientsCount: number;
  timestamp: number;
  issuer: string;
}

interface Result<T> {
  ok: boolean;
  value: T;
}

class DisbursementMock {
  state: {
    authority: string;
    paused: boolean;
    disbursementFee: number;
    maxBatchSize: number;
    disbursements: Map<string, Disbursement>;
    batchLogs: Map<number, BatchLog>;
  } = {
    authority: "ST1AUTH",
    paused: false,
    disbursementFee: 10,
    maxBatchSize: 100,
    disbursements: new Map(),
    batchLogs: new Map(),
  };
  blockHeight: number = 0;
  caller: string = "ST1ISSUER";
  balances: Map<string, number> = new Map([["ST1ISSUER", 10000]]);
  eligibleRecipients: Set<string> = new Set(["ST1RECIPIENT"]);
  auditLogs: Array<{ type: string; details: string }> = [];
  vestingContractBalance: number = 0;

  constructor() {
    this.reset();
  }

  reset() {
    this.state = {
      authority: "ST1AUTH",
      paused: false,
      disbursementFee: 10,
      maxBatchSize: 100,
      disbursements: new Map(),
      batchLogs: new Map(),
    };
    this.blockHeight = 0;
    this.caller = "ST1ISSUER";
    this.balances = new Map([["ST1ISSUER", 10000]]);
    this.eligibleRecipients = new Set(["ST1RECIPIENT"]);
    this.auditLogs = [];
    this.vestingContractBalance = 0;
  }

  isAuthorizedIssuer(caller: string): boolean {
    return caller === this.state.authority || caller === "ST1ISSUER";
  }

  setAuthority(newAuth: string): Result<boolean> {
    if (this.caller !== this.state.authority) return { ok: false, value: ERR_NOT_AUTHORIZED };
    this.state.authority = newAuth;
    return { ok: true, value: true };
  }

  pauseDisbursements(): Result<boolean> {
    if (this.caller !== this.state.authority) return { ok: false, value: ERR_NOT_AUTHORIZED };
    this.state.paused = true;
    return { ok: true, value: true };
  }

  resumeDisbursements(): Result<boolean> {
    if (this.caller !== this.state.authority) return { ok: false, value: ERR_NOT_AUTHORIZED };
    this.state.paused = false;
    return { ok: true, value: true };
  }

  setDisbursementFee(newFee: number): Result<boolean> {
    if (this.caller !== this.state.authority) return { ok: false, value: ERR_NOT_AUTHORIZED };
    if (newFee < 0) return { ok: false, value: ERR_INVALID_AMOUNT };
    this.state.disbursementFee = newFee;
    return { ok: true, value: true };
  }

  setMaxBatchSize(newMax: number): Result<boolean> {
    if (this.caller !== this.state.authority) return { ok: false, value: ERR_NOT_AUTHORIZED };
    if (newMax <= 0) return { ok: false, value: ERR_INVALID_AMOUNT };
    this.state.maxBatchSize = newMax;
    return { ok: true, value: true };
  }

  validateEligibility(recipient: string): Result<boolean> {
    return this.eligibleRecipients.has(recipient) ? { ok: true, value: true } : { ok: false, value: ERR_RECIPIENT_INELIGIBLE };
  }

  checkBalance(issuer: string, amount: number): Result<boolean> {
    return this.balances.get(issuer)! >= amount ? { ok: true, value: true } : { ok: false, value: ERR_INSUFFICIENT_BALANCE };
  }

  ftTransfer(from: string, to: string, amount: number): Result<boolean> {
    if (this.balances.get(from)! < amount) return { ok: false, value: ERR_INSUFFICIENT_BALANCE };
    this.balances.set(from, this.balances.get(from)! - amount);
    this.balances.set(to, (this.balances.get(to) || 0) + amount);
    return { ok: true, value: true };
  }

  logAudit(type: string, details: string): Result<boolean> {
    this.auditLogs.push({ type, details });
    return { ok: true, value: true };
  }

  getLastBatchId(): number {
    let maxId = 0;
    for (const log of this.state.batchLogs.values()) {
      if (log.batchId > maxId) maxId = log.batchId;
    }
    return maxId;
  }

  disburseBenefit(recipient: string, amount: number, vestingSchedule: { unlockTime: number; amount: number }[] | null): Result<number> {
    if (!this.isAuthorizedIssuer(this.caller)) return { ok: false, value: ERR_NOT_AUTHORIZED };
    if (amount <= 0) return { ok: false, value: ERR_INVALID_AMOUNT };
    if (!recipient) return { ok: false, value: ERR_INVALID_RECIPIENT };
    if (vestingSchedule && (vestingSchedule.length > 10 || vestingSchedule.some(s => s.amount <= 0 || s.unlockTime < this.blockHeight))) {
      return { ok: false, value: ERR_INVALID_VESTING_SCHEDULE };
    }
    if (this.state.paused) return { ok: false, value: ERR_CONTRACT_PAUSED };
    if (!this.validateEligibility(recipient).ok) return { ok: false, value: ERR_RECIPIENT_INELIGIBLE };
    if (!this.checkBalance(this.caller, amount).ok) return { ok: false, value: ERR_INSUFFICIENT_BALANCE };
    this.ftTransfer(this.caller, recipient, amount);
    const batchId = this.getLastBatchId() + 1;
    this.state.disbursements.set(`${recipient}-${batchId}`, {
      amount,
      disbursedAt: this.blockHeight,
      issuer: this.caller,
      vestingSchedule,
      claimed: false,
    });
    this.state.batchLogs.set(batchId, {
      batchId,
      totalAmount: amount,
      recipientsCount: 1,
      timestamp: this.blockHeight,
      issuer: this.caller,
    });
    this.logAudit("disburse", `${recipient} ${amount}`);
    return { ok: true, value: batchId };
  }

  batchDisburse(recipients: string[], amounts: number[], vestingSchedules: ({ unlockTime: number; amount: number }[] | null)[]): Result<number> {
    if (recipients.length !== amounts.length || recipients.length !== vestingSchedules.length) return { ok: false, value: ERR_INVALID_BATCH_RECIPIENT };
    if (recipients.length > this.state.maxBatchSize) return { ok: false, value: ERR_BATCH_EXCEEDED_LIMIT };
    if (!this.isAuthorizedIssuer(this.caller)) return { ok: false, value: ERR_NOT_AUTHORIZED };
    if (this.state.paused) return { ok: false, value: ERR_CONTRACT_PAUSED };
    const totalAmount = amounts.reduce((a, b) => a + b, 0);
    if (!this.checkBalance(this.caller, totalAmount).ok) return { ok: false, value: ERR_INSUFFICIENT_BALANCE };
    let success = true;
    recipients.forEach((r, i) => {
      if (success && this.validateEligibility(r).ok) {
        this.ftTransfer(this.caller, r, amounts[i]);
        const batchId = this.getLastBatchId() + 1;
        this.state.disbursements.set(`${r}-${batchId}`, {
          amount: amounts[i],
          disbursedAt: this.blockHeight,
          issuer: this.caller,
          vestingSchedule: vestingSchedules[i],
          claimed: false,
        });
      } else {
        success = false;
      }
    });
    if (!success) return { ok: false, value: ERR_RECIPIENT_INELIGIBLE };
    const batchId = this.getLastBatchId() + 1;
    this.state.batchLogs.set(batchId, {
      batchId,
      totalAmount,
      recipientsCount: recipients.length,
      timestamp: this.blockHeight,
      issuer: this.caller,
    });
    this.logAudit("batch-disburse", `${this.caller} ${totalAmount}`);
    return { ok: true, value: batchId };
  }

  claimVestedTokens(recipient: string, batchId: number): Result<number> {
    const key = `${recipient}-${batchId}`;
    const disp = this.state.disbursements.get(key);
    if (!disp) return { ok: false, value: ERR_INVALID_RECIPIENT };
    if (disp.claimed) return { ok: false, value: ERR_VESTING_ALREADY_CLAIMED };
    if (this.caller !== recipient) return { ok: false, value: ERR_NOT_AUTHORIZED };
    let claimable = 0;
    if (disp.vestingSchedule) {
      disp.vestingSchedule.forEach(s => {
        if (this.blockHeight >= s.unlockTime) claimable += s.amount;
      });
    } else {
      claimable = disp.amount;
    }
    if (claimable <= 0) return { ok: false, value: ERR_INVALID_AMOUNT };
    this.ftTransfer("vesting-contract", recipient, claimable);
    this.state.disbursements.set(key, { ...disp, claimed: true });
    return { ok: true, value: claimable };
  }

  getClaimableAmount(recipient: string, batchId: number): Result<number> {
    const key = `${recipient}-${batchId}`;
    const disp = this.state.disbursements.get(key);
    if (!disp || disp.claimed) return { ok: true, value: 0 };
    let claimable = 0;
    if (disp.vestingSchedule) {
      disp.vestingSchedule.forEach(s => {
        if (this.blockHeight >= s.unlockTime) claimable += s.amount;
      });
    } else {
      claimable = disp.amount;
    }
    return { ok: true, value: claimable };
  }
}

describe("DisbursementContract", () => {
  let contract: DisbursementMock;

  beforeEach(() => {
    contract = new DisbursementMock();
    contract.reset();
  });

  it("sets authority successfully", () => {
    contract.caller = "ST1AUTH";
    const result = contract.setAuthority("ST2AUTH");
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.authority).toBe("ST2AUTH");
  });

  it("rejects set authority by non-authority", () => {
    contract.caller = "ST1ISSUER";
    const result = contract.setAuthority("ST2AUTH");
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_NOT_AUTHORIZED);
  });

  it("pauses disbursements successfully", () => {
    contract.caller = "ST1AUTH";
    const result = contract.pauseDisbursements();
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.paused).toBe(true);
  });

  it("rejects pause by non-authority", () => {
    contract.caller = "ST1ISSUER";
    const result = contract.pauseDisbursements();
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_NOT_AUTHORIZED);
  });

  it("resumes disbursements successfully", () => {
    contract.caller = "ST1AUTH";
    contract.pauseDisbursements();
    const result = contract.resumeDisbursements();
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.paused).toBe(false);
  });

  it("sets disbursement fee successfully", () => {
    contract.caller = "ST1AUTH";
    const result = contract.setDisbursementFee(20);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.disbursementFee).toBe(20);
  });

  it("rejects invalid disbursement fee", () => {
    contract.caller = "ST1AUTH";
    const result = contract.setDisbursementFee(-1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_AMOUNT);
  });

  it("sets max batch size successfully", () => {
    contract.caller = "ST1AUTH";
    const result = contract.setMaxBatchSize(50);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.maxBatchSize).toBe(50);
  });

  it("rejects invalid max batch size", () => {
    contract.caller = "ST1AUTH";
    const result = contract.setMaxBatchSize(0);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_AMOUNT);
  });

  it("disburses benefit successfully without vesting", () => {
    const result = contract.disburseBenefit("ST1RECIPIENT", 1000, null);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(1);
    expect(contract.balances.get("ST1ISSUER")).toBe(9000);
    expect(contract.balances.get("ST1RECIPIENT")).toBe(1000);
    const disp = contract.state.disbursements.get("ST1RECIPIENT-1");
    expect(disp?.amount).toBe(1000);
    expect(disp?.claimed).toBe(false);
    expect(contract.auditLogs.length).toBe(1);
  });

  it("disburses benefit successfully with vesting", () => {
    const schedule = [{ unlockTime: 10, amount: 500 }, { unlockTime: 20, amount: 500 }];
    const result = contract.disburseBenefit("ST1RECIPIENT", 1000, schedule);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(1);
    const disp = contract.state.disbursements.get("ST1RECIPIENT-1");
    expect(disp?.vestingSchedule).toEqual(schedule);
  });

  it("rejects disbursement by non-authorized issuer", () => {
    contract.caller = "ST2FAKE";
    const result = contract.disburseBenefit("ST1RECIPIENT", 1000, null);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_NOT_AUTHORIZED);
  });

  it("rejects disbursement when paused", () => {
    contract.caller = "ST1AUTH";
    contract.pauseDisbursements();
    const result = contract.disburseBenefit("ST1RECIPIENT", 1000, null);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_CONTRACT_PAUSED);
  });

  it("rejects disbursement for ineligible recipient", () => {
    const result = contract.disburseBenefit("ST2INELIGIBLE", 1000, null);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_RECIPIENT_INELIGIBLE);
  });

  it("rejects disbursement with insufficient balance", () => {
    contract.balances.set("ST1ISSUER", 500);
    const result = contract.disburseBenefit("ST1RECIPIENT", 1000, null);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INSUFFICIENT_BALANCE);
  });

  it("rejects invalid vesting schedule", () => {
    const invalidSchedule = [{ unlockTime: 5, amount: 0 }];
    const result = contract.disburseBenefit("ST1RECIPIENT", 1000, invalidSchedule);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_VESTING_SCHEDULE);
  });

  it("rejects batch with mismatched lengths", () => {
    const recipients = ["ST1RECIPIENT", "ST2RECIPIENT"];
    const amounts = [500];
    const schedules = [null, null];
    const result = contract.batchDisburse(recipients, amounts, schedules);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_BATCH_RECIPIENT);
  });

  it("rejects batch exceeding max size", () => {
    contract.state.maxBatchSize = 1;
    const recipients = ["ST1RECIPIENT", "ST2RECIPIENT"];
    const amounts = [500, 500];
    const schedules = [null, null];
    const result = contract.batchDisburse(recipients, amounts, schedules);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_BATCH_EXCEEDED_LIMIT);
  });

  it("claims vested tokens successfully", () => {
    contract.disburseBenefit("ST1RECIPIENT", 1000, [{ unlockTime: 0, amount: 1000 }]);
    contract.blockHeight = 10;
    contract.caller = "ST1RECIPIENT";
    const result = contract.claimVestedTokens("ST1RECIPIENT", 1);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(1000);
    const disp = contract.state.disbursements.get("ST1RECIPIENT-1");
    expect(disp?.claimed).toBe(true);
  });

  it("rejects claim by non-recipient", () => {
    contract.disburseBenefit("ST1RECIPIENT", 1000, null);
    contract.caller = "ST2FAKE";
    const result = contract.claimVestedTokens("ST1RECIPIENT", 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_NOT_AUTHORIZED);
  });

  it("rejects double claim", () => {
    contract.disburseBenefit("ST1RECIPIENT", 1000, null);
    contract.caller = "ST1RECIPIENT";
    contract.claimVestedTokens("ST1RECIPIENT", 1);
    const result = contract.claimVestedTokens("ST1RECIPIENT", 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_VESTING_ALREADY_CLAIMED);
  });

  it("gets claimable amount correctly", () => {
    contract.disburseBenefit("ST1RECIPIENT", 1000, [{ unlockTime: 10, amount: 1000 }]);
    let result = contract.getClaimableAmount("ST1RECIPIENT", 1);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(0);
    contract.blockHeight = 15;
    result = contract.getClaimableAmount("ST1RECIPIENT", 1);
    expect(result.value).toBe(1000);
  });
});