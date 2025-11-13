(define-constant ERR-NOT-AUTHORIZED u200)
(define-constant ERR-INVALID-VESTING-ID u201)
(define-constant ERR-VESTING-ALREADY-EXISTS u202)
(define-constant ERR-INVALID-SCHEDULE u203)
(define-constant ERR-INSUFFICIENT-TOTAL-AMOUNT u204)
(define-constant ERR-UNLOCK-TIME-PAST u205)
(define-constant ERR-NO-VESTED-AMOUNT u206)
(define-constant ERR-CLAIM-EXCEEDED u207)
(define-constant ERR-VESTING-NOT-STARTED u208)
(define-constant ERR-INVALID-MILESTONE u209)
(define-constant ERR-MAX-VESTINGS-EXCEEDED u210)
(define-constant ERR-INVALID-CLIFF-PERIOD u211)
(define-constant ERR-INVALID-TOTAL-SLICES u212)
(define-constant ERR-SLICE-AMOUNT-ZERO u213)
(define-constant ERR-ORACLE-MILESTONE-FAIL u214)
(define-data-var admin principal tx-sender)
(define-data-var max-vestings-per-user uint u50)
(define-data-var vesting-fee uint u5)
(define-map vestings
  { user: principal, vesting-id: uint }
  {
    total-amount: uint,
    start-time: uint,
    cliff-period: uint,
    total-slices: uint,
    slice-duration: uint,
    current-slice: uint,
    claimed-amount: uint,
    milestone-oracle: (optional principal),
    is-time-based: bool,
    is-active: bool
  }
)
(define-map vesting-schedules
  { user: principal, vesting-id: uint }
  (list 20 { slice-index: uint, unlock-time: uint, slice-amount: uint, milestone-hash: (buff 32) })
)
(define-map user-vesting-count
  principal
  uint
)
(define-read-only (get-vesting (user principal) (vesting-id uint))
  (map-get? vestings { user: user, vesting-id: vesting-id })
)
(define-read-only (get-vesting-schedule (user principal) (vesting-id uint))
  (map-get? vesting-schedules { user: user, vesting-id: vesting-id })
)
(define-read-only (get-user-vesting-count (user principal))
  (default-to u0 (map-get? user-vesting-count user))
)
(define-read-only (get-vested-amount (user principal) (vesting-id uint))
  (let (
        (vesting (unwrap! (map-get? vestings { user: user, vesting-id: vesting-id }) (ok u0)))
        (now block-height)
        (current-slice (get current-slice vesting))
        (total-slices (get total-slices vesting))
        (claimed (get claimed-amount vesting))
      )
    (if (or (not (get is-active vesting)) (>= current-slice total-slices))
        (ok (- (get total-amount vesting) claimed))
        (let (
              (unlock-slice (if (> now (+ (get start-time vesting) (get cliff-period vesting)))
                                (/ (- now (+ (get start-time vesting) (get cliff-period vesting))) (get slice-duration vesting))
                                u0))
              (slices-unlocked (min unlock-slice total-slices))
              (total-unlocked (* slices-unlocked (fold get-slice-amount (get-schedule-items vesting) u0)))
            )
          (ok (- total-unlocked claimed))
        )
    )
  )
)
(define-private (get-schedule-items (vesting { user: principal, vesting-id: uint }))
  (default-to (list ) (map-get? vesting-schedules { user: (get user vesting), vesting-id: (get vesting-id vesting) }))
)
(define-private (get-slice-amount (item { slice-index: uint, unlock-time: uint, slice-amount: uint, milestone-hash: (buff 32) }) (acc uint))
  (+ acc (get slice-amount item))
)
(define-private (validate-cliff-period (cliff uint))
  (if (and (<= cliff u365) (>= cliff u0))
      (ok true)
      (err ERR-INVALID-CLIFF-PERIOD))
)
(define-private (validate-total-slices (slices uint))
  (if (and (> slices u0) (<= slices u100))
      (ok true)
      (err ERR-INVALID-TOTAL-SLICES))
)
(define-private (validate-slice-duration (duration uint))
  (if (> duration u0)
      (ok true)
      (err ERR-INVALID-SLICE-DURATION))
)
(define-private (validate-slice-amounts (schedule (list 20 { slice-index: uint, unlock-time: uint, slice-amount: uint, milestone-hash: (buff 32) })) (total uint))
  (if (is-eq (fold validate-slice total (map schedule u0)) total)
      (ok true)
      (err ERR-SLICE-AMOUNT-ZERO))
  (where
    (define-private (validate-slice (item { slice-index: uint, unlock-time: uint, slice-amount: uint, milestone-hash: (buff 32) }) (acc uint))
      (if (> (get slice-amount item) u0)
          (+ acc (get slice-amount item))
          acc
      )
    )
  )
)
(define-private (validate-milestone-oracle (oracle (optional principal)))
  (match oracle
    some-o (if (contract-exists? .MilestoneOracle some-o) (ok true) (err ERR-ORACLE-MILESTONE-FAIL))
    none (ok true)
  )
)
(define-private (is-admin-or-authorized (caller principal))
  (or (is-eq caller (var-get admin)) (contract-call? .DisbursementContract is-authorized-issuer caller))
)
(define-private (update-current-slice (user principal) (vesting-id uint) (vesting ( { total-amount: uint, start-time: uint, cliff-period: uint, total-slices: uint, slice-duration: uint, current-slice: uint, claimed-amount: uint, milestone-oracle: (optional principal), is-time-based: bool, is-active: bool } )))
  (let (
        (now block-height)
        (new-slice (if (get is-time-based vesting)
                       (min (get total-slices vesting) (+ (get current-slice vesting) (/ (- now (get start-time vesting)) (get slice-duration vesting))))
                       (get current-slice vesting)))
      )
    (map-set vestings { user: user, vesting-id: vesting-id }
      (merge vesting { current-slice: new-slice })
    )
    (ok new-slice)
  )
)
(define-public (create-vesting
  (user principal)
  (total-amount uint)
  (start-time uint)
  (cliff-period uint)
  (total-slices uint)
  (slice-duration uint)
  (schedule (list 20 { slice-index: uint, unlock-time: uint, slice-amount: uint, milestone-hash: (buff 32) }))
  (milestone-oracle (optional principal))
  (is-time-based bool)
)
  (let (
        (caller tx-sender)
        (user-count (+ (default-to u0 (map-get? user-vesting-count user)) u1))
      )
    (asserts! (is-admin-or-authorized caller) (err ERR-NOT-AUTHORIZED))
    (asserts! (< user-count (var-get max-vestings-per-user)) (err ERR-MAX-VESTINGS-EXCEEDED))
    (asserts! (>= start-time block-height) (err ERR-UNLOCK-TIME-PAST))
    (try! (validate-cliff-period cliff-period))
    (try! (validate-total-slices total-slices))
    (try! (validate-slice-duration slice-duration))
    (try! (validate-slice-amounts schedule total-amount))
    (try! (validate-milestone-oracle milestone-oracle))
    (asserts! (is-none (map-get? vestings { user: user, vesting-id: user-count })) (err ERR-VESTING-ALREADY-EXISTS))
    (map-set vestings { user: user, vesting-id: user-count }
      {
        total-amount: total-amount,
        start-time: start-time,
        cliff-period: cliff-period,
        total-slices: total-slices,
        slice-duration: slice-duration,
        current-slice: u0,
        claimed-amount: u0,
        milestone-oracle: milestone-oracle,
        is-time-based: is-time-based,
        is-active: true
      }
    )
    (map-set vesting-schedules { user: user, vesting-id: user-count } schedule)
    (map-set user-vesting-count user user-count)
    (try! (ft-transfer? BEN-TOKEN total-amount caller user))
    (ok user-count)
  )
)
(define-public (release-vested-tokens (user principal) (vesting-id uint))
  (let (
        (vesting (unwrap! (map-get? vestings { user: user, vesting-id: vesting-id }) (err ERR-INVALID-VESTING-ID)))
        (vested-result (try! (get-vested-amount user vesting-id)))
        (vested vested-result)
      )
    (asserts! (is-eq tx-sender user) (err ERR-NOT-AUTHORIZED))
    (asserts! (> vested u0) (err ERR-NO-VESTED-AMOUNT))
    (asserts! (>= block-height (+ (get start-time vesting) (get cliff-period vesting))) (err ERR-VESTING-NOT-STARTED))
    (if (get is-time-based vesting)
        (try! (update-current-slice user vesting-id vesting))
        (match (get milestone-oracle vesting)
          some-oracle (try! (contract-call? .MilestoneOracle verify-milestone some-oracle (get-milestone-hash vesting-id)))
          none (ok true)
        )
    )
    (asserts! (<= vested (- (get total-amount vesting) (get claimed-amount vesting))) (err ERR-CLAIM-EXCEEDED))
    (map-set vestings { user: user, vesting-id: vesting-id }
      (merge vesting { claimed-amount: (+ (get claimed-amount vesting) vested) })
    )
    (try! (ft-transfer? BEN-TOKEN vested .DisbursementContract user))
    (ok vested)
  )
)
(define-private (get-milestone-hash (vesting-id uint))
  (get milestone-hash (element-at? (default-to (list ) (map-get? vesting-schedules { user: tx-sender, vesting-id: vesting-id })) vesting-id))
)
(define-public (cancel-vesting (user principal) (vesting-id uint))
  (let (
        (vesting (unwrap! (map-get? vestings { user: user, vesting-id: vesting-id }) (err ERR-INVALID-VESTING-ID)))
      )
    (asserts! (is-admin-or-authorized tx-sender) (err ERR-NOT-AUTHORIZED))
    (asserts! (get is-active vesting) (err ERR-INVALID-VESTING-ID))
    (map-set vestings { user: user, vesting-id: vesting-id }
      (merge vesting { is-active: false })
    )
    (try! (ft-transfer? BEN-TOKEN (- (get total-amount vesting) (get claimed-amount vesting)) tx-sender user))
    (ok true)
  )
)
(define-public (set-admin (new-admin principal))
  (begin
    (asserts! (is-eq tx-sender (var-get admin)) (err ERR-NOT-AUTHORIZED))
    (var-set admin new-admin)
    (ok true)
  )
)
(define-public (set-max-vestings-per-user (new-max uint))
  (begin
    (asserts! (is-eq tx-sender (var-get admin)) (err ERR-NOT-AUTHORIZED))
    (asserts! (> new-max u0) (err ERR-INVALID-TOTAL-SLICES))
    (var-set max-vestings-per-user new-max)
    (ok true)
  )
)
(define-public (set-vesting-fee (new-fee uint))
  (begin
    (asserts! (is-eq tx-sender (var-get admin)) (err ERR-NOT-AUTHORIZED))
    (asserts! (>= new-fee u0) (err ERR-INVALID-SCHEDULE))
    (var-set vesting-fee new-fee)
    (ok true)
  )
)
(define-public (get-next-vesting-id (user principal))
  (ok (+ (default-to u0 (map-get? user-vesting-count user)) u1))
)