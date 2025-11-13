import { describe, it, expect, beforeEach } from "vitest";
import { uintCV, principalCV, listCV, tupleCV, optionalCV, noneCV, bufferCV } from "@stacks/transactions";

const ERR_NOT_AUTHORIZED = 200;
const ERR_INVALID_VESTING_ID = 201;
const ERR_VESTING_ALREADY_EXISTS = 202;
const ERR_INVALID_SCHEDULE = 203;
const ERR_INSUFFICIENT_TOTAL_AMOUNT = 204;
const ERR_UNLOCK_TIME_PAST = 205;
const ERR_NO_VESTED_AMOUNT = 206;
const ERR_CLAIM_EXCEEDED = 207;
const ERR_VESTING_NOT_STARTED = 208;
const ERR_INVALID_MILESTONE = 209;
const ERR_MAX_VESTINGS_EXCEEDED = 210;
const ERR_INVALID_CLIFF_PERIOD = 211;
const ERR_INVALID_TOTAL_SLICES = 212;
const ERR_SLICE_AMOUNT_ZERO = 213;
const ERR_ORACLE_MILESTONE_FAIL = 214;

interface Vesting {
  totalAmount: number;
  startTime: number;
  cliffPeriod: number;
  totalSlices: number;
  sliceDuration: number;
  currentSlice: number;
  claimedAmount: number;
  milestoneOracle: string | null;
  isTimeBased: boolean;
  isActive: boolean;
}

interface ScheduleItem {
  sliceIndex: number;
  unlockTime: number;
  sliceAmount: number;
  milestoneHash: Buffer;
}

interface Result<T> {
  ok: boolean;
  value: T;
}

class VestingMock {
  state: {
    admin: string;
    maxVestingsPerUser: number;
    vestingFee: number;
    vestings: Map<string, Vesting>;
    vestingSchedules: Map<string, ScheduleItem[]>;
    userVestingCount: Map<string, number>;
  } = {
    admin: "ST1ADMIN",
    maxVestingsPerUser: 50,
    vestingFee: 5,
    vestings: new Map(),
    vestingSchedules: new Map(),
    userVestingCount: new Map(),
  };
  blockHeight: number = 0;
  caller: string = "ST1ADMIN";
  balances: Map<string, number> = new Map([["ST1ADMIN", 10000], ["ST1USER", 0]]);

  constructor() {
    this.reset();
  }

  reset() {
    this.state = {
      admin: "ST1ADMIN",
      maxVestingsPerUser: 50,
      vestingFee: 5,
      vestings: new Map(),
      vestingSchedules: new Map(),
      userVestingCount: new Map(),
    };
    this.blockHeight = 0;
    this.caller = "ST1ADMIN";
    this.balances = new Map([["ST1ADMIN", 10000], ["ST1USER", 0]]);
  }

  isAdminOrAuthorized(caller: string): boolean {
    return caller === this.state.admin || caller === "ST1ISSUER";
  }

  validateCliffPeriod(cliff: number): Result<boolean> {
    return (cliff >= 0 && cliff <= 365) ? { ok: true, value: true } : { ok: false, value: ERR_INVALID_CLIFF_PERIOD };
  }

  validateTotalSlices(slices: number): Result<boolean> {
    return (slices > 0 && slices <= 100) ? { ok: true, value: true } : { ok: false, value: ERR_INVALID_TOTAL_SLICES };
  }

  validateSliceDuration(duration: number): Result<boolean> {
    return duration > 0 ? { ok: true, value: true } : { ok: false, value: 0 };
  }

  validateSliceAmounts(schedule: ScheduleItem[], total: number): Result<boolean> {
    const sum = schedule.reduce((acc, item) => acc + (item.sliceAmount > 0 ? item.sliceAmount : 0), 0);
    return sum === total ? { ok: true, value: true } : { ok: false, value: ERR_SLICE_AMOUNT_ZERO };
  }

  validateMilestoneOracle(oracle: string | null): Result<boolean> {
    return oracle === null || oracle === "ST1ORACLE" ? { ok: true, value: true } : { ok: false, value: ERR_ORACLE_MILESTONE_FAIL };
  }

  ftTransfer(from: string, to: string, amount: number): Result<boolean> {
    if (this.balances.get(from)! < amount) return { ok: false, value: 0 };
    this.balances.set(from, this.balances.get(from)! - amount);
    this.balances.set(to, (this.balances.get(to) || 0) + amount);
    return { ok: true, value: true };
  }

  getVestedAmount(user: string, vestingId: number): Result<number> {
    const key = `${user}-${vestingId}`;
    const vesting = this.state.vestings.get(key);
    if (!vesting) return { ok: true, value: 0 };
    if (!vesting.isActive || vesting.currentSlice >= vesting.totalSlices) {
      return { ok: true, value: vesting.totalAmount - vesting.claimedAmount };
    }
    const unlockSlice = Math.max(0, Math.floor((this.blockHeight - vesting.startTime - vesting.cliffPeriod) / vesting.sliceDuration));
    const slicesUnlocked = Math.min(unlockSlice, vesting.totalSlices);
    const schedule = this.state.vestingSchedules.get(key) || [];
    const totalUnlocked = schedule.slice(0, slicesUnlocked).reduce((acc, item) => acc + item.sliceAmount, 0);
    return { ok: true, value: totalUnlocked - vesting.claimedAmount };
  }

  updateCurrentSlice(user: string, vestingId: number, vesting: Vesting): Result<number> {
    if (!vesting.isTimeBased) return { ok: true, value: vesting.currentSlice };
    const newSlice = Math.min(vesting.totalSlices, vesting.currentSlice + Math.floor((this.blockHeight - vesting.startTime) / vesting.sliceDuration));
    const newVesting = { ...vesting, currentSlice: newSlice };
    this.state.vestings.set(`${user}-${vestingId}`, newVesting);
    return { ok: true, value: newSlice };
  }

  verifyMilestone(oracle: string, hash: Buffer): Result<boolean> {
    return oracle === "ST1ORACLE" && hash.toString('hex') === 'deadbeef' ? { ok: true, value: true } : { ok: false, value: ERR_INVALID_MILESTONE };
  }

  createVesting(
    user: string,
    totalAmount: number,
    startTime: number,
    cliffPeriod: number,
    totalSlices: number,
    sliceDuration: number,
    schedule: ScheduleItem[],
    milestoneOracle: string | null,
    isTimeBased: boolean
  ): Result<number> {
    if (!this.isAdminOrAuthorized(this.caller)) return { ok: false, value: ERR_NOT_AUTHORIZED };
    const userCount = (this.state.userVestingCount.get(user) || 0) + 1;
    if (userCount > this.state.maxVestingsPerUser) return { ok: false, value: ERR_MAX_VESTINGS_EXCEEDED };
    if (startTime < this.blockHeight) return { ok: false, value: ERR_UNLOCK_TIME_PAST };
    if (!this.validateCliffPeriod(cliffPeriod).ok) return { ok: false, value: ERR_INVALID_CLIFF_PERIOD };
    if (!this.validateTotalSlices(totalSlices).ok) return { ok: false, value: ERR_INVALID_TOTAL_SLICES };
    if (!this.validateSliceDuration(sliceDuration).ok) return { ok: false, value: 0 };
    if (!this.validateSliceAmounts(schedule, totalAmount).ok) return { ok: false, value: ERR_SLICE_AMOUNT_ZERO };
    if (!this.validateMilestoneOracle(milestoneOracle).ok) return { ok: false, value: ERR_ORACLE_MILESTONE_FAIL };
    const key = `${user}-${userCount}`;
    if (this.state.vestings.has(key)) return { ok: false, value: ERR_VESTING_ALREADY_EXISTS };
    this.state.vestings.set(key, {
      totalAmount,
      startTime,
      cliffPeriod,
      totalSlices,
      sliceDuration,
      currentSlice: 0,
      claimedAmount: 0,
      milestoneOracle,
      isTimeBased,
      isActive: true,
    });
    this.state.vestingSchedules.set(key, schedule);
    this.state.userVestingCount.set(user, userCount);
    this.ftTransfer(this.caller, user, totalAmount);
    return { ok: true, value: userCount };
  }

  releaseVestedTokens(user: string, vestingId: number): Result<number> {
    const key = `${user}-${vestingId}`;
    const vesting = this.state.vestings.get(key);
    if (!vesting) return { ok: false, value: ERR_INVALID_VESTING_ID };
    if (this.caller !== user) return { ok: false, value: ERR_NOT_AUTHORIZED };
    const vested = this.getVestedAmount(user, vestingId).value;
    if (vested <= 0) return { ok: false, value: ERR_NO_VESTED_AMOUNT };
    if (this.blockHeight < vesting.startTime + vesting.cliffPeriod) return { ok: false, value: ERR_VESTING_NOT_STARTED };
    if (vesting.isTimeBased) {
      this.updateCurrentSlice(user, vestingId, vesting);
    } else if (vesting.milestoneOracle) {
      const schedule = this.state.vestingSchedules.get(key) || [];
      const hash = schedule[vestingId]?.milestoneHash || Buffer.from('invalid');
      if (!this.verifyMilestone(vesting.milestoneOracle, hash).ok) return { ok: false, value: ERR_INVALID_MILESTONE };
    }
    if (vested > vesting.totalAmount - vesting.claimedAmount) return { ok: false, value: ERR_CLAIM_EXCEEDED };
    const newVesting = { ...vesting, claimedAmount: vesting.claimedAmount + vested };
    this.state.vestings.set(key, newVesting);
    this.ftTransfer(user, "ST1DISBURSE", vested);
    return { ok: true, value: vested };
  }

  cancelVesting(user: string, vestingId: number): Result<boolean> {
    const key = `${user}-${vestingId}`;
    const vesting = this.state.vestings.get(key);
    if (!vesting) return { ok: false, value: ERR_INVALID_VESTING_ID };
    if (!this.isAdminOrAuthorized(this.caller)) return { ok: false, value: ERR_NOT_AUTHORIZED };
    if (!vesting.isActive) return { ok: false, value: ERR_INVALID_VESTING_ID };
    const remaining = vesting.totalAmount - vesting.claimedAmount;
    vesting.isActive = false;
    this.state.vestings.set(key, vesting);
    this.ftTransfer(user, this.caller, remaining);
    return { ok: true, value: true };
  }

  setAdmin(newAdmin: string): Result<boolean> {
    if (this.caller !== this.state.admin) return { ok: false, value: ERR_NOT_AUTHORIZED };
    this.state.admin = newAdmin;
    return { ok: true, value: true };
  }

  setMaxVestingsPerUser(newMax: number): Result<boolean> {
    if (this.caller !== this.state.admin) return { ok: false, value: ERR_NOT_AUTHORIZED };
    if (newMax <= 0) return { ok: false, value: ERR_INVALID_TOTAL_SLICES };
    this.state.maxVestingsPerUser = newMax;
    return { ok: true, value: true };
  }

  setVestingFee(newFee: number): Result<boolean> {
    if (this.caller !== this.state.admin) return { ok: false, value: ERR_NOT_AUTHORIZED };
    if (newFee < 0) return { ok: false, value: ERR_INVALID_SCHEDULE };
    this.state.vestingFee = newFee;
    return { ok: true, value: true };
  }

  getNextVestingId(user: string): Result<number> {
    return { ok: true, value: (this.state.userVestingCount.get(user) || 0) + 1 };
  }
}

describe("VestingContract", () => {
  let contract: VestingMock;

  beforeEach(() => {
    contract = new VestingMock();
    contract.reset();
  });

  it("sets admin successfully", () => {
    contract.caller = "ST1ADMIN";
    const result = contract.setAdmin("ST2ADMIN");
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.admin).toBe("ST2ADMIN");
  });

  it("rejects set admin by non-admin", () => {
    contract.caller = "ST1USER";
    const result = contract.setAdmin("ST2ADMIN");
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_NOT_AUTHORIZED);
  });

  it("sets max vestings per user successfully", () => {
    contract.caller = "ST1ADMIN";
    const result = contract.setMaxVestingsPerUser(100);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.maxVestingsPerUser).toBe(100);
  });

  it("rejects invalid max vestings", () => {
    contract.caller = "ST1ADMIN";
    const result = contract.setMaxVestingsPerUser(0);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_TOTAL_SLICES);
  });

  it("sets vesting fee successfully", () => {
    contract.caller = "ST1ADMIN";
    const result = contract.setVestingFee(10);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.vestingFee).toBe(10);
  });

  it("rejects invalid vesting fee", () => {
    contract.caller = "ST1ADMIN";
    const result = contract.setVestingFee(-1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_SCHEDULE);
  });

  it("rejects create vesting by non-authorized", () => {
    contract.caller = "ST1FAKE";
    const schedule = [{ sliceIndex: 0, unlockTime: 10, sliceAmount: 500, milestoneHash: Buffer.from('deadbeef') }];
    const result = contract.createVesting("ST1USER", 1000, 5, 0, 2, 10, schedule, null, true);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_NOT_AUTHORIZED);
  });

  it("rejects vesting with past start time", () => {
    const schedule = [{ sliceIndex: 0, unlockTime: 10, sliceAmount: 500, milestoneHash: Buffer.from('deadbeef') }];
    contract.blockHeight = 10;
    const result = contract.createVesting("ST1USER", 1000, 5, 0, 2, 10, schedule, null, true);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_UNLOCK_TIME_PAST);
  });

  it("rejects invalid cliff period", () => {
    const schedule = [{ sliceIndex: 0, unlockTime: 10, sliceAmount: 500, milestoneHash: Buffer.from('deadbeef') }];
    const result = contract.createVesting("ST1USER", 1000, 5, 366, 2, 10, schedule, null, true);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_CLIFF_PERIOD);
  });

  it("rejects invalid total slices", () => {
    const schedule = [{ sliceIndex: 0, unlockTime: 10, sliceAmount: 500, milestoneHash: Buffer.from('deadbeef') }];
    const result = contract.createVesting("ST1USER", 1000, 5, 0, 101, 10, schedule, null, true);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_TOTAL_SLICES);
  });

  it("rejects slice amounts not matching total", () => {
    const schedule = [{ sliceIndex: 0, unlockTime: 10, sliceAmount: 400, milestoneHash: Buffer.from('deadbeef') }];
    const result = contract.createVesting("ST1USER", 1000, 5, 0, 2, 10, schedule, null, true);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_SLICE_AMOUNT_ZERO);
  });

  it("rejects invalid milestone oracle", () => {
    const schedule = [{ sliceIndex: 0, unlockTime: 10, sliceAmount: 1000, milestoneHash: Buffer.from('deadbeef') }];
    const result = contract.createVesting("ST1USER", 1000, 5, 0, 1, 10, schedule, "ST2INVALID", false);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_ORACLE_MILESTONE_FAIL);
  });

  it("rejects max vestings exceeded", () => {
    contract.state.maxVestingsPerUser = 0;
    const schedule = [{ sliceIndex: 0, unlockTime: 10, sliceAmount: 1000, milestoneHash: Buffer.from('deadbeef') }];
    const result = contract.createVesting("ST1USER", 1000, 5, 0, 1, 10, schedule, null, true);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_MAX_VESTINGS_EXCEEDED);
  });

  it("releases vested tokens successfully for time-based", () => {
    const schedule = [{ sliceIndex: 0, unlockTime: 10, sliceAmount: 1000, milestoneHash: Buffer.from('deadbeef') }];
    contract.createVesting("ST1USER", 1000, 0, 0, 1, 10, schedule, null, true);
    contract.blockHeight = 15;
    contract.caller = "ST1USER";
    const result = contract.releaseVestedTokens("ST1USER", 1);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(1000);
    const vesting = contract.state.vestings.get("ST1USER-1");
    expect(vesting?.claimedAmount).toBe(1000);
  });

  it("rejects release by non-user", () => {
    const schedule = [{ sliceIndex: 0, unlockTime: 10, sliceAmount: 1000, milestoneHash: Buffer.from('deadbeef') }];
    contract.createVesting("ST1USER", 1000, 0, 0, 1, 10, schedule, null, true);
    contract.caller = "ST1FAKE";
    const result = contract.releaseVestedTokens("ST1USER", 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_NOT_AUTHORIZED);
  });

  it("rejects release with no vested amount", () => {
    const schedule = [{ sliceIndex: 0, unlockTime: 10, sliceAmount: 1000, milestoneHash: Buffer.from('deadbeef') }];
    contract.createVesting("ST1USER", 1000, 0, 0, 1, 10, schedule, null, true);
    contract.caller = "ST1USER";
    const result = contract.releaseVestedTokens("ST1USER", 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_NO_VESTED_AMOUNT);
  });

  it("rejects release with invalid milestone", () => {
    const schedule = [{ sliceIndex: 0, unlockTime: 10, sliceAmount: 1000, milestoneHash: Buffer.from('invalid') }];
    contract.createVesting("ST1USER", 1000, 0, 0, 1, 10, schedule, "ST1ORACLE", false);
    contract.blockHeight = 15;
    contract.caller = "ST1USER";
    const result = contract.releaseVestedTokens("ST1USER", 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_MILESTONE);
  });

  it("cancels vesting successfully", () => {
    const schedule = [{ sliceIndex: 0, unlockTime: 10, sliceAmount: 1000, milestoneHash: Buffer.from('deadbeef') }];
    contract.createVesting("ST1USER", 1000, 0, 0, 1, 10, schedule, null, true);
    contract.releaseVestedTokens("ST1USER", 1);
    contract.caller = "ST1ADMIN";
    const result = contract.cancelVesting("ST1USER", 1);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    const vesting = contract.state.vestings.get("ST1USER-1");
    expect(vesting?.isActive).toBe(false);
  });

  it("rejects cancel by non-authorized", () => {
    const schedule = [{ sliceIndex: 0, unlockTime: 10, sliceAmount: 1000, milestoneHash: Buffer.from('deadbeef') }];
    contract.createVesting("ST1USER", 1000, 0, 0, 1, 10, schedule, null, true);
    contract.caller = "ST1FAKE";
    const result = contract.cancelVesting("ST1USER", 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_NOT_AUTHORIZED);
  });

  it("rejects cancel inactive vesting", () => {
    const schedule = [{ sliceIndex: 0, unlockTime: 10, sliceAmount: 1000, milestoneHash: Buffer.from('deadbeef') }];
    contract.createVesting("ST1USER", 1000, 0, 0, 1, 10, schedule, null, true);
    contract.caller = "ST1ADMIN";
    contract.cancelVesting("ST1USER", 1);
    const result = contract.cancelVesting("ST1USER", 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_VESTING_ID);
  });

  it("gets vested amount correctly before unlock", () => {
    const schedule = [{ sliceIndex: 0, unlockTime: 10, sliceAmount: 1000, milestoneHash: Buffer.from('deadbeef') }];
    contract.createVesting("ST1USER", 1000, 0, 0, 1, 10, schedule, null, true);
    const result = contract.getVestedAmount("ST1USER", 1);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(0);
  });

  it("gets vested amount correctly after unlock", () => {
    const schedule = [{ sliceIndex: 0, unlockTime: 10, sliceAmount: 1000, milestoneHash: Buffer.from('deadbeef') }];
    contract.createVesting("ST1USER", 1000, 0, 0, 1, 10, schedule, null, true);
    contract.blockHeight = 15;
    const result = contract.getVestedAmount("ST1USER", 1);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(1000);
  });

  it("gets next vesting id correctly", () => {
    const result = contract.getNextVestingId("ST1USER");
    expect(result.ok).toBe(true);
    expect(result.value).toBe(1);
    contract.createVesting("ST1USER", 1000, 5, 0, 1, 10, [{ sliceIndex: 0, unlockTime: 10, sliceAmount: 1000, milestoneHash: Buffer.from('deadbeef') }], null, true);
    const result2 = contract.getNextVestingId("ST1USER");
    expect(result2.value).toBe(2);
  });
});