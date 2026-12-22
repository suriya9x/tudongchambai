# Security Specification — ChấmBài

## 1. Data Invariants
- Every document in `exams`, `exams/{examId}/versions`, `classes`, and `classes/{classId}/results` MUST belong to a single verified teacher (`ownerId == request.auth.uid`).
- Subcollection documents (`versions` and `results`) MUST verify parent existence and ownership (`get(...)` Master Gate) on single-document reads and writes.
- Every `allow list` rule MUST evaluate `resource.data.ownerId == request.auth.uid` directly without delegating filtering to the client.
- No base64 image payloads are stored in Firestore; only compact answer maps, scores, and wrong-question arrays with strict size bounds.
- `ownerId`, `createdAt`, `examId`, and `classId` are immutable after creation.
- Timestamps `createdAt` (on create) and `updatedAt` (on create and update) MUST equal `request.time`.

## 2. The "Dirty Dozen" Malicious Payloads
1. **Unauthenticated read**: Unauthenticated client requests `GET /classes/c1`. -> Expected: `PERMISSION_DENIED`.
2. **Unverified email write**: Auth token has `email_verified: false` attempting `CREATE /classes/c1`. -> Expected: `PERMISSION_DENIED`.
3. **Cross-tenant owner spoofing**: User A attempts `CREATE /exams/e1` with `ownerId: "userB"`. -> Expected: `PERMISSION_DENIED`.
4. **Shadow field injection**: User A sends `CREATE /classes/c1` with extra field `isVerified: true`. -> Expected: `PERMISSION_DENIED`.
5. **ID poisoning attack**: User A sends `CREATE /classes/{1500-char string}`. -> Expected: `PERMISSION_DENIED`.
6. **Client-forged timestamp**: User A sends `CREATE /exams/e1` with `createdAt: "2020-01-01"`. -> Expected: `PERMISSION_DENIED`.
7. **Orphaned result write**: User A sends `CREATE /classes/nonexistent/results/r1`. -> Expected: `PERMISSION_DENIED`.
8. **Cross-tenant subcollection hijack**: User A sends `CREATE /classes/userB_class/results/r1` with `ownerId: userA`. -> Expected: `PERMISSION_DENIED`.
9. **Immutable ownerId change**: User A sends `UPDATE /exams/e1` modifying `ownerId`. -> Expected: `PERMISSION_DENIED`.
10. **Value poisoning on score**: User A sends `UPDATE /classes/c1/results/r1` with `totalScore: "hacked"`. -> Expected: `PERMISSION_DENIED`.
11. **Unbounded array bomb**: User A sends `CREATE /classes/c1/results/r1` with `wrongList` having 500 items. -> Expected: `PERMISSION_DENIED`.
12. **Blanket list scraping**: User A sends `LIST /classes` without `where('ownerId', '==', userA)`. -> Expected: `PERMISSION_DENIED`.
