# Vellum Security Specification (`security_spec.md`)

## 1. Threat Model & Authorization Invariants
- **Default Deny**: Unmatched Firestore paths deny all `read` and `write` operations.
- **Verified Identity Gate**: All reads and writes require `request.auth != null` AND a verified sign-in factor:
  - Google Sign-In (`email_verified == true`),
  - Passwordless Email Link (`email_verified == true`),
  - Verified Email/Password (`email_verified == true`), or
  - Phone SMS OTP (`request.auth.token.firebase.sign_in_provider == 'phone'`).
- **Strict Ownership Isolation (No Horizontal Escalation)**:
  - `/users/{userId}` and subcollections `/users/{userId}/conversations/{conversationId}` and `/users/{userId}/roles/{roleId}` are readable, writable, and deletable **only** when `request.auth.uid == userId`.
  - Document ownership fields (`uid` on `UserProfile`, `ownerId` on `SyncedConversation` and `SyncedRole`) must match `request.auth.uid` on create and remain **immutable** on update.
- **No Unintended PII Exposure**:
  - `email`, `phoneNumber`, and private chat transcripts live strictly under owner-only `/users/{userId}` documents. No public user directory exists.
- **No Client Role / Privilege Escalation**:
  - Neither `UserProfile` nor subcollections accept arbitrary `role`, `isAdmin`, or unlisted keys (`hasOnly` enforced on every write).
- **Schema & Type Validation (Preventing Data Pollution / DoS)**:
  - Strict field whitelists (`hasOnly` + `hasAll`), explicit primitive type validation, string length caps, numeric range bounds (`temperature` between `0` and `2`), and bounded list sizes (`messages.size() <= 150`).
  - No `JSON.stringify` blob storage; messages are stored as native Firestore lists of maps.

## 2. Dirty Dozen Attack Scenarios Covered
1. Unauthenticated read/write to `/users/{uid}` -> **DENY**
2. Unverified Email/Password user attempting Firestore read/write before clicking verification email -> **DENY**
3. Cross-user read/write/delete (`/users/alice` accessed by `bob`) -> **DENY**
4. Impersonation on create (`bob` creating `/users/bob` with `uid: 'alice'`, or `/users/bob/conversations/c1` with `ownerId: 'alice'`) -> **DENY**
5. Ownership mutation on update (`alice` attempting to reassign `ownerId` or `uid` or change immutable `createdAt`) -> **DENY**
6. Unexpected field / privilege escalation payload (`{ ..., isAdmin: true }`) -> **DENY**
7. Wrong primitive types (`updatedAt: "now"` or `messages: "[]"` JSON string) -> **DENY**
8. Oversized strings / unbounded lists (`messages` > 150 items, `title` > 240 chars) -> **DENY**
9. Out-of-bounds temperature (`temperature: 99` or `-1`) -> **DENY**
10. Document ID / path mismatch (`id: 'other'` under `.../conversations/c1`) -> **DENY**
11. Unlisted collection read/write (`/secrets/doc`, `/test/connection`) -> **DENY**
12. Genuine verified Google, Email Link, Verified Email/Password, and Phone OTP owners performing full CRUD on their own `/users/{uid}/...` docs -> **ALLOW**
