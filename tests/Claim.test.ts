import { describe, it, expect, beforeEach } from "vitest";
import {
  uintCV,
  principalCV,
  stringAsciiCV,
  optionalCV,
  noneCV,
  tupleCV,
} from "@stacks/transactions";

const ERR_NOT_AUTHORIZED = 300;
const ERR_INVALID_CLAIM_ID = 301;
const ERR_CLAIM_ALREADY_PROCESSED = 302;
const ERR_INSUFFICIENT_CLAIM_AMOUNT = 303;
const ERR_RECIPIENT_NOT_ELIGIBLE = 304;
const ERR_CLAIM_PERIOD_EXPIRED = 305;
const ERR_CLAIM_NOT_YET_STARTED = 306;
const ERR_MAX_CLAIMS_EXCEEDED = 307;
const ERR_INVALID_RECURRING_PARAM = 308;
const ERR_ORACLE_CLAIM_FAIL = 309;
const ERR_AUDIT_RECORD_FAILED = 310;
const ERR_INVALID_CLAIM_TYPE = 311;
const ERR_DUPLICATE_CLAIM = 312;
const ERR_CLAIM_STATUS_INVALID = 313;
const ERR_MIN_CLAIM_AMOUNT = 314;
const ERR_MAX_CLAIM_FREQUENCY = 315;

interface Claim {
  amount: number;
  claimedAt: number;
  status: string;
  claimType: string;
  recurringInterval: number | null;
  nextClaimTime: number | null;
  totalClaimed: number;
  isProcessed: boolean;
  oracleVerified: boolean;
}

interface ClaimLink {
  disbursementBatch: number;
  vestingId: number | null;
}

interface Result<T> {
  ok: boolean;
  value: T;
}

class ClaimMock {
  state: {
    claimAdmin: string;
    maxClaimsPerUser: number;
    claimProcessingFee: number;
    minClaimAmount: number;
    claims: Map<string, Claim>;
    userClaimCount: Map<string, number>;
    claimDisbursementLinks: Map<number, ClaimLink>;
  } = {
    claimAdmin: "ST1CLAIMADMIN",
    maxClaimsPerUser: 20,
    claimProcessingFee: 2,
    minClaimAmount: 100,
    claims: new Map(),
    userClaimCount: new Map(),
    claimDisbursementLinks: new Map(),
  };
  blockHeight: number = 0;
  caller: string = "ST1CLAIMANT";

  constructor() {
    this.reset();
  }

  reset() {
    this.state = {
      claimAdmin: "ST1CLAIMADMIN",
      maxClaimsPerUser: 20,
      claimProcessingFee: 2,
      minClaimAmount: 100,
      claims: new Map(),
      userClaimCount: new Map(),
      claimDisbursementLinks: new Map(),
    };
    this.blockHeight = 0;
    this.caller = "ST1CLAIMANT";
  }

  isAdminOrBeneficiary(caller: string, claimant: string): boolean {
    return (
      caller === this.state.claimAdmin ||
      caller === claimant ||
      claimant === "ST1REGISTERED"
    );
  }

  checkClaimEligibility(claimant: string, claimId: number): boolean {
    return claimant === "ST1REGISTERED" && claimId >= 0;
  }

  recordAuditClaim(claimKey: string, amount: number): Result<boolean> {
    return { ok: true, value: true };
  }

  getEligibleClaimAmount(claimant: string, claimId: number): Result<number> {
    const key = `${claimant}-${claimId}`;
    const claim = this.state.claims.get(key);
    if (!claim || claim.isProcessed) return { ok: true, value: 0 };
    if (claim.nextClaimTime !== null && this.blockHeight < claim.nextClaimTime)
      return { ok: true, value: 0 };
    return claim.amount >= this.state.minClaimAmount
      ? { ok: true, value: claim.amount }
      : { ok: false, value: ERR_MIN_CLAIM_AMOUNT };
  }

  updateNextClaimTime(claim: Claim, interval: number | null): Result<number> {
    if (interval === null) {
      const newClaim = { ...claim, status: "completed", isProcessed: true };
      this.state.claims.set(`${claim.claimant}-${claim.claimId}`, newClaim);
      return { ok: true, value: 0 };
    }
    const newTime = this.blockHeight + interval;
    const newClaim = { ...claim, nextClaimTime: newTime, status: "scheduled" };
    this.state.claims.set(`${claim.claimant}-${claim.claimId}`, newClaim);
    return { ok: true, value: newTime };
  }

  transferClaimAmount(
    claimant: string,
    amount: number,
    batch: number
  ): Result<boolean> {
    return { ok: true, value: true };
  }

  releaseForClaim(
    claimant: string,
    vestingId: number,
    amount: number
  ): Result<boolean> {
    return { ok: true, value: true };
  }

  initiateClaim(
    claimant: string,
    amount: number,
    claimType: string,
    recurringInterval: number | null,
    disbursementBatch: number,
    vestingId: number | null
  ): Result<number> {
    if (!this.isAdminOrBeneficiary(this.caller, claimant))
      return { ok: false, value: ERR_NOT_AUTHORIZED };
    const userCount = (this.state.userClaimCount.get(claimant) || 0) + 1;
    if (userCount > this.state.maxClaimsPerUser)
      return { ok: false, value: ERR_MAX_CLAIMS_EXCEEDED };
    if (amount < this.state.minClaimAmount)
      return { ok: false, value: ERR_MIN_CLAIM_AMOUNT };
    if (!["one-time", "recurring", "milestone"].includes(claimType))
      return { ok: false, value: ERR_INVALID_CLAIM_TYPE };
    if (
      recurringInterval !== null &&
      (recurringInterval <= 0 || recurringInterval > 365)
    )
      return { ok: false, value: ERR_INVALID_RECURRING_PARAM };
    if (!this.checkClaimEligibility(claimant, userCount))
      return { ok: false, value: ERR_RECIPIENT_NOT_ELIGIBLE };
    const key = `${claimant}-${userCount}`;
    if (this.state.claims.has(key))
      return { ok: false, value: ERR_DUPLICATE_CLAIM };
    this.state.claims.set(key, {
      amount,
      claimedAt: 0,
      status: "pending",
      claimType,
      recurringInterval,
      nextClaimTime: recurringInterval !== null ? this.blockHeight : null,
      totalClaimed: 0,
      isProcessed: false,
      oracleVerified: false,
    });
    this.state.userClaimCount.set(claimant, userCount);
    this.state.claimDisbursementLinks.set(userCount, {
      disbursementBatch,
      vestingId,
    });
    this.recordAuditClaim(key, amount);
    return { ok: true, value: userCount };
  }

  processClaim(claimant: string, claimId: number): Result<number> {
    const key = `${claimant}-${claimId}`;
    const claim = this.state.claims.get(key);
    if (!claim) return { ok: false, value: ERR_INVALID_CLAIM_ID };
    if (this.caller !== claimant)
      return { ok: false, value: ERR_NOT_AUTHORIZED };
    if (claim.isProcessed)
      return { ok: false, value: ERR_CLAIM_ALREADY_PROCESSED };
    const eligible = this.getEligibleClaimAmount(claimant, claimId);
    if (!eligible.ok || eligible.value === 0)
      return { ok: false, value: ERR_INSUFFICIENT_CLAIM_AMOUNT };
    const link = this.state.claimDisbursementLinks.get(claimId);
    if (!link) return { ok: false, value: ERR_INVALID_CLAIM_ID };
    if (claim.claimType === "milestone") {
      const verified = true; // Mock
      if (!verified) return { ok: false, value: ERR_ORACLE_CLAIM_FAIL };
      const newClaim = { ...claim, oracleVerified: true };
      this.state.claims.set(key, newClaim);
    }
    this.transferClaimAmount(claimant, eligible.value, link.disbursementBatch);
    if (link.vestingId !== null) {
      this.releaseForClaim(claimant, link.vestingId, eligible.value);
    }
    const newClaim = {
      ...claim,
      claimedAt: this.blockHeight,
      totalClaimed: claim.totalClaimed + eligible.value,
      isProcessed: true,
    };
    this.state.claims.set(key, newClaim);
    this.updateNextClaimTime(newClaim, claim.recurringInterval);
    this.recordAuditClaim(key, eligible.value);
    return { ok: true, value: eligible.value };
  }

  cancelClaim(claimant: string, claimId: number): Result<boolean> {
    const key = `${claimant}-${claimId}`;
    const claim = this.state.claims.get(key);
    if (!claim) return { ok: false, value: ERR_INVALID_CLAIM_ID };
    if (!this.isAdminOrBeneficiary(this.caller, claimant))
      return { ok: false, value: ERR_NOT_AUTHORIZED };
    if (claim.status !== "pending")
      return { ok: false, value: ERR_CLAIM_STATUS_INVALID };
    const newClaim = { ...claim, status: "cancelled" };
    this.state.claims.set(key, newClaim);
    this.state.claimDisbursementLinks.delete(claimId);
    return { ok: true, value: true };
  }

  setClaimAdmin(newAdmin: string): Result<boolean> {
    if (this.caller !== this.state.claimAdmin)
      return { ok: false, value: ERR_NOT_AUTHORIZED };
    this.state.claimAdmin = newAdmin;
    return { ok: true, value: true };
  }

  setMaxClaimsPerUser(newMax: number): Result<boolean> {
    if (this.caller !== this.state.claimAdmin)
      return { ok: false, value: ERR_NOT_AUTHORIZED };
    if (newMax <= 0) return { ok: false, value: ERR_MAX_CLAIMS_EXCEEDED };
    this.state.maxClaimsPerUser = newMax;
    return { ok: true, value: true };
  }

  setMinClaimAmount(newMin: number): Result<boolean> {
    if (this.caller !== this.state.claimAdmin)
      return { ok: false, value: ERR_NOT_AUTHORIZED };
    if (newMin < 0) return { ok: false, value: ERR_MIN_CLAIM_AMOUNT };
    this.state.minClaimAmount = newMin;
    return { ok: true, value: true };
  }

  setClaimProcessingFee(newFee: number): Result<boolean> {
    if (this.caller !== this.state.claimAdmin)
      return { ok: false, value: ERR_NOT_AUTHORIZED };
    if (newFee < 0) return { ok: false, value: ERR_INSUFFICIENT_CLAIM_AMOUNT };
    this.state.claimProcessingFee = newFee;
    return { ok: true, value: true };
  }

  getNextClaimId(claimant: string): Result<number> {
    return {
      ok: true,
      value: (this.state.userClaimCount.get(claimant) || 0) + 1,
    };
  }

  resetClaimStatus(claimant: string, claimId: number): Result<boolean> {
    const key = `${claimant}-${claimId}`;
    const claim = this.state.claims.get(key);
    if (!claim) return { ok: false, value: ERR_INVALID_CLAIM_ID };
    if (this.caller !== this.state.claimAdmin)
      return { ok: false, value: ERR_NOT_AUTHORIZED };
    const newClaim = { ...claim, isProcessed: false, status: "pending" };
    this.state.claims.set(key, newClaim);
    return { ok: true, value: true };
  }
}

describe("ClaimContract", () => {
  let contract: ClaimMock;

  beforeEach(() => {
    contract = new ClaimMock();
    contract.reset();
  });

  it("sets claim admin successfully", () => {
    contract.caller = "ST1CLAIMADMIN";
    const result = contract.setClaimAdmin("ST2ADMIN");
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.claimAdmin).toBe("ST2ADMIN");
  });

  it("rejects set claim admin by non-admin", () => {
    contract.caller = "ST1CLAIMANT";
    const result = contract.setClaimAdmin("ST2ADMIN");
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_NOT_AUTHORIZED);
  });

  it("sets max claims per user successfully", () => {
    contract.caller = "ST1CLAIMADMIN";
    const result = contract.setMaxClaimsPerUser(30);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.maxClaimsPerUser).toBe(30);
  });

  it("rejects invalid max claims", () => {
    contract.caller = "ST1CLAIMADMIN";
    const result = contract.setMaxClaimsPerUser(0);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_MAX_CLAIMS_EXCEEDED);
  });

  it("sets min claim amount successfully", () => {
    contract.caller = "ST1CLAIMADMIN";
    const result = contract.setMinClaimAmount(200);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.minClaimAmount).toBe(200);
  });

  it("rejects invalid min claim amount", () => {
    contract.caller = "ST1CLAIMADMIN";
    const result = contract.setMinClaimAmount(-1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_MIN_CLAIM_AMOUNT);
  });

  it("sets claim processing fee successfully", () => {
    contract.caller = "ST1CLAIMADMIN";
    const result = contract.setClaimProcessingFee(5);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.claimProcessingFee).toBe(5);
  });

  it("rejects invalid claim processing fee", () => {
    contract.caller = "ST1CLAIMADMIN";
    const result = contract.setClaimProcessingFee(-1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INSUFFICIENT_CLAIM_AMOUNT);
  });

  it("initiates claim successfully for one-time", () => {
    const result = contract.initiateClaim(
      "ST1REGISTERED",
      500,
      "one-time",
      null,
      1,
      null
    );
    expect(result.ok).toBe(true);
    expect(result.value).toBe(1);
    const claim = contract.state.claims.get("ST1REGISTERED-1");
    expect(claim?.amount).toBe(500);
    expect(claim?.claimType).toBe("one-time");
    expect(claim?.status).toBe("pending");
  });

  it("initiates claim successfully for recurring", () => {
    const result = contract.initiateClaim(
      "ST1REGISTERED",
      500,
      "recurring",
      30,
      1,
      null
    );
    expect(result.ok).toBe(true);
    expect(result.value).toBe(1);
    const claim = contract.state.claims.get("ST1REGISTERED-1");
    expect(claim?.recurringInterval).toBe(30);
    expect(claim?.nextClaimTime).toBe(0);
  });

  it("rejects max claims exceeded", () => {
    contract.state.maxClaimsPerUser = 0;
    const result = contract.initiateClaim(
      "ST1REGISTERED",
      500,
      "one-time",
      null,
      1,
      null
    );
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_MAX_CLAIMS_EXCEEDED);
  });

  it("rejects insufficient claim amount", () => {
    const result = contract.initiateClaim(
      "ST1REGISTERED",
      50,
      "one-time",
      null,
      1,
      null
    );
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_MIN_CLAIM_AMOUNT);
  });

  it("rejects invalid claim type", () => {
    const result = contract.initiateClaim(
      "ST1REGISTERED",
      500,
      "invalid",
      null,
      1,
      null
    );
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_CLAIM_TYPE);
  });

  it("rejects invalid recurring interval", () => {
    const result = contract.initiateClaim(
      "ST1REGISTERED",
      500,
      "recurring",
      400,
      1,
      null
    );
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_RECURRING_PARAM);
  });

  it("rejects process claim by non-claimant", () => {
    contract.initiateClaim("ST1REGISTERED", 500, "one-time", null, 1, null);
    contract.caller = "ST1FAKE";
    const result = contract.processClaim("ST1REGISTERED", 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_NOT_AUTHORIZED);
  });

  it("rejects already processed claim", () => {
    contract.initiateClaim("ST1REGISTERED", 500, "one-time", null, 1, null);
    contract.caller = "ST1REGISTERED";
    contract.processClaim("ST1REGISTERED", 1);
    const result = contract.processClaim("ST1REGISTERED", 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_CLAIM_ALREADY_PROCESSED);
  });

  it("cancels claim successfully", () => {
    contract.initiateClaim("ST1REGISTERED", 500, "one-time", null, 1, null);
    contract.caller = "ST1CLAIMADMIN";
    const result = contract.cancelClaim("ST1REGISTERED", 1);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    const claim = contract.state.claims.get("ST1REGISTERED-1");
    expect(claim?.status).toBe("cancelled");
  });

  it("resets claim status successfully", () => {
    contract.initiateClaim("ST1REGISTERED", 500, "one-time", null, 1, null);
    contract.caller = "ST1REGISTERED";
    contract.processClaim("ST1REGISTERED", 1);
    contract.caller = "ST1CLAIMADMIN";
    const result = contract.resetClaimStatus("ST1REGISTERED", 1);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    const claim = contract.state.claims.get("ST1REGISTERED-1");
    expect(claim?.status).toBe("pending");
    expect(claim?.isProcessed).toBe(false);
  });

  it("rejects reset by non-admin", () => {
    contract.initiateClaim("ST1REGISTERED", 500, "one-time", null, 1, null);
    contract.caller = "ST1FAKE";
    const result = contract.resetClaimStatus("ST1REGISTERED", 1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_NOT_AUTHORIZED);
  });

  it("gets next claim id correctly", () => {
    const result = contract.getNextClaimId("ST1REGISTERED");
    expect(result.ok).toBe(true);
    expect(result.value).toBe(1);
    contract.initiateClaim("ST1REGISTERED", 500, "one-time", null, 1, null);
    const result2 = contract.getNextClaimId("ST1REGISTERED");
    expect(result2.value).toBe(2);
  });
});
