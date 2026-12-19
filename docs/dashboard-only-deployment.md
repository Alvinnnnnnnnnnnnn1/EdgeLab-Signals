# Independent read-only dashboard deployment

The dashboard replaces only its own Next.js process and preserves loopback port3000. It opens production SQLite physically read-only, performs no schema migrations, and cannot acquire source/market admission, run acquisition, send Telegram, or signal another worker. Fixture/window views read persisted records; the status route no longer loads the entire historical log table.

`dashboardReadOnlyGate` therefore allows queued, known periodic source jobs with no deadline. Such jobs do not require a source pause for this isolated operation. Active source work, active admission, imminent hard source/market deadlines, CORE delivery, unresolved paid requests, changed/expired leases and held M1 still block deployment. UTC offsets are compared as instants. This gate does not replace or change market/source deployment guards.

The operator must additionally verify pinned source/build files, fresh actual process identities and token ownership, frozen financial/model files, supplemental protection and all six independently restored recovery proofs. A completed immutable recovery point can be re-reviewed by exact private-file bindings; its original capture timestamp remains explicit. No old snapshot may overwrite live SQLite during code rollback.

Observe at least165seconds awake after cutover. Check the actual port3000 browser, historical statistics/filter/CSV parity, and unchanged source/market/M1 identities and leases. No paid scans or notification tests are part of dashboard verification.
