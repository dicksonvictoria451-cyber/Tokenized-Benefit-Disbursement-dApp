(define-constant ERR-NOT-AUTHORIZED u300)
(define-constant ERR-INVALID-CLAIM-ID u301)
(define-constant ERR-CLAIM-ALREADY-PROCESSED u302)
(define-constant ERR-INSUFFICIENT-CLAIM-AMOUNT u303)
(define-constant ERR-RECIPIENT-NOT-ELIGIBLE u304)
(define-constant ERR-CLAIM-PERIOD-EXPIRED u305)
(define-constant ERR-CLAIM-NOT-YET-STARTED u306)
(define-constant ERR-MAX-CLAIMS-EXCEEDED u307)
(define-constant ERR-INVALID-RECURRING-PARAM u308)
(define-constant ERR-ORACLE-CLAIM-FAIL u309)
(define-constant ERR-AUDIT-RECORD-FAILED u310)
(define-constant ERR-INVALID-CLAIM-TYPE u311)
(define-constant ERR-DUPLICATE-CLAIM u312)
(define-constant ERR-CLAIM-STATUS-INVALID u313)
(define-constant ERR-MIN-CLAIM-AMOUNT u314)
(define-constant ERR-MAX-CLAIM-FREQUENCY u315)
(define-data-var claim-admin principal tx-sender)
(define-data-var max-claims-per-user uint u20)
(define-data-var claim-processing-fee uint u2)
(define-data-var min-claim-amount uint u100)
(define-map claims
  { claimant: principal, claim-id: uint }
  {
    amount: uint,
    claimed-at: uint,
    status: (string-ascii 10),
    claim-type: (string-ascii 15),
    recurring-interval: (optional uint),
    next-claim-time: (optional uint),
    total-claimed: uint,
    is-processed: bool,
    oracle-verified: bool
  }
)
(define-map user-claim-count
  principal
  uint
)
(define-map claim-disbursement-links
  { claim-id: uint }
  { disbursement-batch: uint, vesting-id: (optional uint) }
)
(define-read-only (get-claim (claimant principal) (claim-id uint))
  (map-get? claims { claimant: claimant, claim-id: claim-id })
)
(define-read-only (get-user-claim-count (claimant principal))
  (default-to u0 (map-get? user-claim-count claimant))
)
(define-read-only (get-claim-status (claimant principal) (claim-id uint))
  (match (map-get? claims { claimant: claimant, claim-id: claim-id })
    some-claim (get status some-claim)
    "inactive"
  )
)
(define-read-only (get-eligible-claim-amount (claimant principal) (claim-id uint))
  (let (
        (claim (unwrap! (map-get? claims { claimant: claimant, claim-id: claim-id }) (ok u0)))
        (now block-height)
        (next-time (get next-claim-time claim))
      )
    (if (and (not (get is-processed claim)) (or (is-none next-time) (>= now (unwrap-panic next-time))))
        (if (> (get amount claim) (var-get min-claim-amount))
            (ok (get amount claim))
            (err ERR-MIN-CLAIM-AMOUNT)
        )
        (ok u0)
    )
  )
)
(define-private (validate-claim-amount (amount uint))
  (if (>= amount (var-get min-claim-amount))
      (ok true)
      (err ERR-MIN-CLAIM-AMOUNT))
)
(define-private (validate-recurring-interval (interval (optional uint)))
  (match interval
    some-int (if (and (> some-int u0) (<= some-int u365)) (ok true) (err ERR-INVALID-RECURRING-PARAM))
    none (ok true)
  )
)
(define-private (validate-claim-type (claim-type (string-ascii 15)))
  (if (or (is-eq claim-type "one-time") (is-eq claim-type "recurring") (is-eq claim-type "milestone"))
      (ok true)
      (err ERR-INVALID-CLAIM-TYPE))
)
(define-private (is-admin-or-beneficiary (caller principal) (claimant principal))
  (or (is-eq caller (var-get claim-admin)) (is-eq caller claimant) (contract-call? .UserRegistry is-registered-beneficiary claimant))
)
(define-private (check-claim-eligibility (claimant principal) (claim-id uint))
  (and (contract-call? .EligibilityOracle is-eligible claimant) (contract-call? .DisbursementContract is-valid-recipient claimant claim-id))
)
(define-private (record-audit-claim (claim { claimant: principal, claim-id: uint }) (amount uint))
  (contract-call? .AuditContract log-claim-event { claimant: (get claimant claim), amount: amount, timestamp: block-height })
)
(define-private (update-next-claim-time (claim { claimant: principal, claim-id: uint }) (interval (optional uint)))
  (match interval
    some-int
      (let ((new-time (+ block-height some-int)))
        (map-set claims { claimant: (get claimant claim), claim-id: (get claim-id claim) }
          (merge claim { next-claim-time: (some new-time), status: "scheduled" })
        )
        (ok new-time)
      )
    none
      (map-set claims { claimant: (get claimant claim), claim-id: (get claim-id claim) }
        (merge claim { status: "completed", is-processed: true })
      )
      (ok u0)
  )
)
(define-public (initiate-claim
  (claimant principal)
  (amount uint)
  (claim-type (string-ascii 15))
  (recurring-interval (optional uint))
  (disbursement-batch uint)
  (vesting-id (optional uint))
)
  (let (
        (caller tx-sender)
        (user-count (+ (default-to u0 (map-get? user-claim-count claimant)) u1))
      )
    (asserts! (is-admin-or-beneficiary caller claimant) (err ERR-NOT-AUTHORIZED))
    (asserts! (< user-count (var-get max-claims-per-user)) (err ERR-MAX-CLAIMS-EXCEEDED))
    (try! (validate-claim-amount amount))
    (try! (validate-claim-type claim-type))
    (try! (validate-recurring-interval recurring-interval))
    (asserts! (check-claim-eligibility claimant user-count) (err ERR-RECIPIENT-NOT-ELIGIBLE))
    (asserts! (is-none (map-get? claims { claimant: claimant, claim-id: user-count })) (err ERR-DUPLICATE-CLAIM))
    (map-set claims { claimant: claimant, claim-id: user-count }
      {
        amount: amount,
        claimed-at: u0,
        status: "pending",
        claim-type: claim-type,
        recurring-interval: recurring-interval,
        next-claim-time: (if (is-some recurring-interval) (some block-height) none),
        total-claimed: u0,
        is-processed: false,
        oracle-verified: false
      }
    )
    (map-set user-claim-count claimant user-count)
    (map-set claim-disbursement-links { claim-id: user-count }
      { disbursement-batch: disbursement-batch, vesting-id: vesting-id }
    )
    (try! (record-audit-claim { claimant: claimant, claim-id: user-count } amount))
    (ok user-count)
  )
)
(define-public (process-claim (claimant principal) (claim-id uint))
  (let (
        (claim (unwrap! (map-get? claims { claimant: claimant, claim-id: claim-id }) (err ERR-INVALID-CLAIM-ID)))
        (eligible-amount (try! (get-eligible-claim-amount claimant claim-id)))
        (link (unwrap! (map-get? claim-disbursement-links { claim-id: claim-id }) (err ERR-INVALID-CLAIM-ID)))
      )
    (asserts! (is-eq tx-sender claimant) (err ERR-NOT-AUTHORIZED))
    (asserts! (not (get is-processed claim)) (err ERR-CLAIM-ALREADY-PROCESSED))
    (asserts! (> eligible-amount u0) (err ERR-INSUFFICIENT-CLAIM-AMOUNT))
    (if (is-eq (get claim-type claim) "milestone")
        (begin
          (asserts! (contract-call? .EligibilityOracle verify-claim-milestone claimant claim-id) (err ERR-ORACLE-CLAIM-FAIL))
          (map-set claims { claimant: claimant, claim-id: claim-id }
            (merge claim { oracle-verified: true })
          )
        )
        (ok true)
    )
    (try! (contract-call? .DisbursementContract transfer-claim-amount claimant eligible-amount (get disbursement-batch link)))
    (if (is-some (get vesting-id link))
        (try! (contract-call? .VestingContract release-for-claim claimant (unwrap-panic (get vesting-id link)) eligible-amount))
        (ok true)
    )
    (map-set claims { claimant: claimant, claim-id: claim-id }
      (merge claim {
        claimed-at: block-height,
        total-claimed: (+ (get total-claimed claim) eligible-amount),
        is-processed: true
      })
    )
    (try! (update-next-claim-time claim (get recurring-interval claim)))
    (try! (record-audit-claim { claimant: claimant, claim-id: claim-id } eligible-amount))
    (ok eligible-amount)
  )
)
(define-public (cancel-claim (claimant principal) (claim-id uint))
  (let (
        (claim (unwrap! (map-get? claims { claimant: claimant, claim-id: claim-id }) (err ERR-INVALID-CLAIM-ID)))
      )
    (asserts! (is-admin-or-beneficiary tx-sender claimant) (err ERR-NOT-AUTHORIZED))
    (asserts! (is-eq (get status claim) "pending") (err ERR-CLAIM-STATUS-INVALID))
    (map-set claims { claimant: claimant, claim-id: claim-id }
      (merge claim { status: "cancelled" })
    )
    (map-delete claim-disbursement-links { claim-id: claim-id })
    (ok true)
  )
)
(define-public (set-claim-admin (new-admin principal))
  (begin
    (asserts! (is-eq tx-sender (var-get claim-admin)) (err ERR-NOT-AUTHORIZED))
    (var-set claim-admin new-admin)
    (ok true)
  )
)
(define-public (set-max-claims-per-user (new-max uint))
  (begin
    (asserts! (is-eq tx-sender (var-get claim-admin)) (err ERR-NOT-AUTHORIZED))
    (asserts! (> new-max u0) (err ERR-MAX-CLAIMS-EXCEEDED))
    (var-set max-claims-per-user new-max)
    (ok true)
  )
)
(define-public (set-min-claim-amount (new-min uint))
  (begin
    (asserts! (is-eq tx-sender (var-get claim-admin)) (err ERR-NOT-AUTHORIZED))
    (asserts! (>= new-min u0) (err ERR-MIN-CLAIM-AMOUNT))
    (var-set min-claim-amount new-min)
    (ok true)
  )
)
(define-public (set-claim-processing-fee (new-fee uint))
  (begin
    (asserts! (is-eq tx-sender (var-get claim-admin)) (err ERR-NOT-AUTHORIZED))
    (asserts! (>= new-fee u0) (err ERR-INSUFFICIENT-CLAIM-AMOUNT))
    (var-set claim-processing-fee new-fee)
    (ok true)
  )
)
(define-public (get-next-claim-id (claimant principal))
  (ok (+ (default-to u0 (map-get? user-claim-count claimant)) u1))
)
(define-public (reset-claim-status (claimant principal) (claim-id uint))
  (let (
        (claim (unwrap! (map-get? claims { claimant: claimant, claim-id: claim-id }) (err ERR-INVALID-CLAIM-ID)))
      )
    (asserts! (is-eq tx-sender (var-get claim-admin)) (err ERR-NOT-AUTHORIZED))
    (map-set claims { claimant: claimant, claim-id: claim-id }
      (merge claim { is-processed: false, status: "pending" })
    )
    (ok true)
  )
)