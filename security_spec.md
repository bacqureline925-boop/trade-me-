# Firestore Security Specification (`security_spec.md`)

## 1. Data Invariants
1. **Owner Isolation**: Every user settings record, analyzed knowledge document, trading strategy, trade execution record, backtest run, and chat message must have `ownerId == request.auth.uid` and require `request.auth.token.email_verified == true`.
2. **PII Isolation**: User profile records (`/users/{userId}`) contain email addresses and must only allow `get`, `create`, and `update` by the matching `userId == request.auth.uid`; `list` is strictly denied (`allow list: if false;`).
3. **Immutable Ownership & Timestamps**: `ownerId` and `createdAt` (or `executedAt`) cannot be mutated on `update`. All server timestamps (`createdAt`, `updatedAt`, `executedAt`) must equal `request.time`.
4. **Terminal Trade State Lock**: Once a trade in `/trades/{tradeId}` transitions to `status == 'CLOSED'`, no subsequent updates are permitted (`existing().status != 'CLOSED'`).
5. **Bounded Payloads & Path Hardening**: All document IDs must satisfy `^[a-zA-Z0-9_\-]+$` (`<= 128` chars). Every string field has strict `.size()` bounds and every array has strict `.size()` bounds plus index-0 type checking.
6. **Zero Query Delegation**: Every `allow list` block explicitly validates `resource.data.ownerId == request.auth.uid`.

## 2. Adversarial Test Payloads ("Dirty Dozen")
1. **Identity Spoofing on Strategy Create**: `{ ownerId: "other-uid", ... }` -> `PERMISSION_DENIED`.
2. **Shadow Field Injection on TradingSettings**: `{ ...validSettings, isProAccount: true }` -> `PERMISSION_DENIED` (`hasOnly` rejects).
3. **Unverified Email Write on KnowledgeDoc**: `auth.token.email_verified = false` -> `PERMISSION_DENIED`.
4. **Oversized Document ID Poisoning**: `/strategies/${"a".repeat(300)}` -> `PERMISSION_DENIED`.
5. **Blanket User List Scraping**: `list /users` -> `PERMISSION_DENIED`.
6. **Backdated Timestamp Manipulation**: `{ ...validDoc, createdAt: "2020-01-01T00:00:00Z" }` -> `PERMISSION_DENIED` (`!= request.time`).
7. **Terminal Trade Reopen Attack**: `update /trades/{id}` when `existing().status == 'CLOSED'` -> `PERMISSION_DENIED`.
8. **Value Poisoning on Trade Update**: `update /trades/{id}` setting `exitPrice: "malicious-string"` -> `PERMISSION_DENIED`.
9. **Role Escalation on User Profile**: `create /users/{uid}` with `role: "admin"` -> `PERMISSION_DENIED`.
10. **Cross-Tenant Query Leak on Backtests**: `list /backtests` without `where("ownerId", "==", auth.uid)` -> `PERMISSION_DENIED`.
11. **Unbounded Array Resource Exhaustion**: `knowledgeDocs.concepts` with 100 entries or integer element `[123]` -> `PERMISSION_DENIED`.
12. **Owner Transfer Attack on Strategy Update**: `update /strategies/{id}` changing `ownerId` -> `PERMISSION_DENIED`.
