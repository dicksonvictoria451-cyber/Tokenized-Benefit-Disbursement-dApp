(define-constant ERR-NOT-AUTHORIZED u100)
(define-constant ERR-INVALID-AMOUNT u101)
(define-constant ERR-INVALID-RECIPIENT u102)
(define-constant ERR-INVALID-VESTING-SCHEDULE u103)
(define-constant ERR-RECIPIENT-INELIGIBLE u104)
(define-constant ERR-INSUFFICIENT-BALANCE u105)
(define-constant ERR-CONTRACT-PAUSED u106)
(define-constant ERR-INVALID-UNLOCK-TIME u107)
(define-constant ERR-VESTING-ALREADY-CLAIMED u108)
(define-constant ERR-BATCH-EXCEEDED-LIMIT u109)
(define-constant ERR-INVALID-BATCH-RECIPIENT u110)
(define-constant ERR-ORACLE-FAILURE u111)
(define-constant ERR-AUDIT-LOG-FAILED u112)
(define-data-var authority principal tx-sender)
(define-data-var paused bool false)
(define-data-var disbursement-fee uint u10)
(define-data-var max-batch-size uint u100)
(define-map disbursements
  { recipient: principal, batch-id: uint }
  {
    amount: uint,
    disbursed-at: uint,
    issuer: principal,
    vesting-schedule: (optional (list 10 { unlock-time: uint, amount: uint })),
    claimed: bool
  }
)
(define-map batch-logs
  uint
  {
    batch-id: uint,
    total-amount: uint,
    recipients-count: uint,
    timestamp: uint,
    issuer: principal
  }
)
(define-read-only (get-disbursement (recipient principal) (batch-id uint))
  (map-get? disbursements { recipient: recipient, batch-id: batch-id })
)
(define-read-only (get-batch-log (batch-id uint))
  (map-get? batch-logs batch-id)
)
(define-read-only (is-paused)
  (var-get paused)
)
(define-read-only (get-authority)
  (var-get authority)
)
(define-read-only (get-disbursement-fee)
  (var-get disbursement-fee)
)
(define-read-only (get-max-batch-size)
  (var-get max-batch-size)
)
(define-private (validate-amount (amount uint))
  (if (> amount u0)
      (ok true)
      (err ERR-INVALID-AMOUNT))
)
(define-private (validate-recipient (recipient principal))
  (if (is-principal recipient)
      (ok true)
      (err ERR-INVALID-RECIPIENT))
)
(define-private (validate-vesting-schedule (schedule (optional (list 10 { unlock-time: uint, amount: uint }))))
  (match schedule
    some-sched
      (if (and (<= (len some-sched) u10) (fold validate-schedule-item some-sched true))
          (ok true)
          (err ERR-INVALID-VESTING-SCHEDULE))
    none (ok true)
  )
  (where
    (define-private (validate-schedule-item (item { unlock-time: uint, amount: uint }) (acc bool))
      (and acc (> (get amount item) u0) (>= (get unlock-time item) block-height))
    )
  )
)
(define-private (validate-eligibility (recipient principal))
  (contract-call? .EligibilityOracle is-eligible recipient)
)
(define-private (check-balance (issuer principal) (amount uint))
  (if (>= (ft-get-balance BEN-TOKEN issuer) amount)
      (ok true)
      (err ERR-INSUFFICIENT-BALANCE))
)
(define-private (is-authorized-issuer (caller principal))
  (or (is-eq caller (var-get authority)) (contract-call? .UserRegistry is-issuer caller))
)
(define-private (check-paused)
  (asserts! (not (var-get paused)) (err ERR-CONTRACT-PAUSED))
)
(define-private (log-audit (event { type: (string-ascii 20), details: (string-ascii 100) }))
  (contract-call? .AuditContract log-event event)
)
(define-public (set-authority (new-auth principal))
  (begin
    (asserts! (is-eq tx-sender (var-get authority)) (err ERR-NOT-AUTHORIZED))
    (var-set authority new-auth)
    (ok true)
  )
)
(define-public (pause-disbursements)
  (begin
    (asserts! (is-eq tx-sender (var-get authority)) (err ERR-NOT-AUTHORIZED))
    (var-set paused true)
    (ok true)
  )
)
(define-public (resume-disbursements)
  (begin
    (asserts! (is-eq tx-sender (var-get authority)) (err ERR-NOT-AUTHORIZED))
    (var-set paused false)
    (ok true)
  )
)
(define-public (set-disbursement-fee (new-fee uint))
  (begin
    (asserts! (is-eq tx-sender (var-get authority)) (err ERR-NOT-AUTHORIZED))
    (asserts! (>= new-fee u0) (err ERR-INVALID-AMOUNT))
    (var-set disbursement-fee new-fee)
    (ok true)
  )
)
(define-public (set-max-batch-size (new-max uint))
  (begin
    (asserts! (is-eq tx-sender (var-get authority)) (err ERR-NOT-AUTHORIZED))
    (asserts! (> new-max u0) (err ERR-INVALID-AMOUNT))
    (var-set max-batch-size new-max)
    (ok true)
  )
)
(define-public (disburse-benefit
  (recipient principal)
  (amount uint)
  (vesting-schedule (optional (list 10 { unlock-time: uint, amount: uint })))
)
  (let (
        (caller tx-sender)
        (batch-id u0)
      )
    (try! (is-authorized-issuer caller))
    (try! (validate-amount amount))
    (try! (validate-recipient recipient))
    (try! (validate-vesting-schedule vesting-schedule))
    (try! (check-paused))
    (try! (validate-eligibility recipient))
    (try! (check-balance caller amount))
    (try! (ft-transfer? BEN-TOKEN amount caller recipient))
    (as-max-len?
      (let ((last-batch (get-last-batch-id)))
        (+ last-batch u1)
      )
      u256
    )
    (let (
          (new-batch-id (unwrap-panic (as-max-len? (+ (get-last-batch-id) u1) u256)))
          (audit-log (log-audit { type: "disburse", details: (format-u recipient amount) }))
        )
      (try! audit-log)
      (map-set disbursements
        { recipient: recipient, batch-id: new-batch-id }
        {
          amount: amount,
          disbursed-at: block-height,
          issuer: caller,
          vesting-schedule: vesting-schedule,
          claimed: false
        }
      )
      (map-set batch-logs new-batch-id
        {
          batch-id: new-batch-id,
          total-amount: amount,
          recipients-count: u1,
          timestamp: block-height,
          issuer: caller
        }
      )
      (ok new-batch-id)
    )
  )
)
(define-private (get-last-batch-id)
  (fold
    (lambda (key acc)
      (if (> (get batch-id (unwrap-panic (map-get? batch-logs key))) acc)
          (get batch-id (unwrap-panic (map-get? batch-logs key)))
          acc
      )
    )
    (keys batch-logs)
    u0
  )
)
(define-public (batch-disburse
  (recipients (list 100 principal))
  (amounts (list 100 uint))
  (vesting-schedules (list 100 (optional (list 10 { unlock-time: uint, amount: uint }))))
)
  (let (
        (caller tx-sender)
        (recip-count (len recipients))
        (total-amount (fold + amounts u0))
      )
    (asserts! (is-eq (len recipients) (len amounts)) (err ERR-INVALID-BATCH-RECIPIENT))
    (asserts! (is-eq (len recipients) (len vesting-schedules)) (err ERR-INVALID-BATCH-RECIPIENT))
    (asserts! (<= recip-count (var-get max-batch-size)) (err ERR-BATCH-EXCEEDED-LIMIT))
    (try! (is-authorized-issuer caller))
    (try! (check-paused))
    (try! (check-balance caller total-amount))
    (fold
      (lambda (idx prev-result)
        (if prev-result
            (let (
                  (recip (unwrap! (element-at? recipients idx) (err ERR-INVALID-BATCH-RECIPIENT)))
                  (amt (unwrap! (element-at? amounts idx) (err ERR-INVALID-AMOUNT)))
                  (sched (unwrap! (element-at? vesting-schedules idx) none))
                  (eligible (try! (validate-eligibility recip)))
                )
              (if eligible
                  (begin
                    (try! (ft-transfer? BEN-TOKEN amt caller recip))
                    (let ((new-batch-id (unwrap-panic (as-max-len? (+ (get-last-batch-id) u1) u256))))
                      (map-set disbursements
                        { recipient: recip, batch-id: new-batch-id }
                        {
                          amount: amt,
                          disbursed-at: block-height,
                          issuer: caller,
                          vesting-schedule: sched,
                          claimed: false
                        }
                      )
                    )
                    true
                  )
                  false
              )
            )
            false
        )
      )
      (range u0 recip-count)
      true
    )
    (let (
          (new-batch-id (unwrap-panic (as-max-len? (+ (get-last-batch-id) u1) u256)))
          (audit-result (try! (log-audit { type: "batch-disburse", details: (format-u caller total-amount) })))
        )
      (map-set batch-logs new-batch-id
        {
          batch-id: new-batch-id,
          total-amount: total-amount,
          recipients-count: (len recipients),
          timestamp: block-height,
          issuer: caller
        }
      )
      (ok new-batch-id)
    )
  )
)
(define-public (claim-vested-tokens (recipient principal) (batch-id uint))
  (let (
        (disp (map-get? disbursements { recipient: recipient, batch-id: batch-id }))
      )
    (match disp
      some-d
        (begin
          (asserts! (not (get claimed some-d)) (err ERR-VESTING-ALREADY-CLAIMED))
          (asserts! (is-eq recipient tx-sender) (err ERR-NOT-AUTHORIZED))
          (let (
                (now block-height)
                (sched (get vesting-schedule some-d))
                (claimable (fold
                  (lambda (item acc)
                    (if (>= now (get unlock-time item))
                        (+ acc (get amount item))
                        acc
                    )
                  )
                  (default-to (list ) sched)
                  u0
                ))
              )
            (asserts! (> claimable u0) (err ERR-INVALID-AMOUNT))
            (try! (ft-transfer? BEN-TOKEN claimable .VestingContract recipient))
            (map-set disbursements
              { recipient: recipient, batch-id: batch-id }
              (merge some-d { claimed: true })
            )
            (ok claimable)
          )
        )
      (err ERR-INVALID-RECIPIENT)
    )
  )
)
(define-public (get-claimable-amount (recipient principal) (batch-id uint))
  (let (
        (disp (map-get? disbursements { recipient: recipient, batch-id: batch-id }))
      )
    (match disp
      some-d
        (if (get claimed some-d)
            (ok u0)
            (let (
                  (sched (get vesting-schedule some-d))
                  (claimable (fold
                    (lambda (item acc)
                      (if (>= block-height (get unlock-time item))
                          (+ acc (get amount item))
                          acc
                      )
                    )
                    (default-to (list ) sched)
                    u0
                  ))
                )
              (ok claimable)
            )
        )
      (ok u0)
    )
  )
)