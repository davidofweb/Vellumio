/**
 * Firestore Security Rules Verification Matrix (Dirty Dozen)
 * Covers all authorization, ownership, verification, immutability,
 * and schema boundary checks enforced by `firestore.rules`.
 */

export interface SecurityRuleTestCase {
  id: string;
  description: string;
  actor: 'anonymous' | 'unverified_email' | 'google_alice' | 'phone_otp_alice' | 'google_bob';
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  expected: 'ALLOW' | 'DENY';
}

export const FIRESTORE_SECURITY_TEST_CASES: SecurityRuleTestCase[] = [
  {
    id: 'DD-01',
    description: 'Unauthenticated client cannot read any user profile',
    actor: 'anonymous',
    operation: 'get',
    path: '/users/alice',
    expected: 'DENY',
  },
  {
    id: 'DD-02',
    description: 'Unverified Email/Password account cannot write profile before verification',
    actor: 'unverified_email',
    operation: 'create',
    path: '/users/alice',
    expected: 'DENY',
  },
  {
    id: 'DD-03',
    description: 'User directory listing (/users) is blocked for all accounts',
    actor: 'google_alice',
    operation: 'list',
    path: '/users',
    expected: 'DENY',
  },
  {
    id: 'DD-04',
    description: 'Cross-user horizontal read on private conversation is denied',
    actor: 'google_bob',
    operation: 'get',
    path: '/users/alice/conversations/chat_1',
    expected: 'DENY',
  },
  {
    id: 'DD-05',
    description: 'Cross-user write/delete on private role is denied',
    actor: 'google_bob',
    operation: 'delete',
    path: '/users/alice/roles/role_1',
    expected: 'DENY',
  },
  {
    id: 'DD-06',
    description: 'Spoofing ownerId on conversation create is denied',
    actor: 'google_bob',
    operation: 'create',
    path: '/users/bob/conversations/chat_spoof',
    expected: 'DENY',
  },
  {
    id: 'DD-07',
    description: 'Privilege escalation extra field (isAdmin: true) is rejected by hasOnly',
    actor: 'google_alice',
    operation: 'create',
    path: '/users/alice',
    expected: 'DENY',
  },
  {
    id: 'DD-08',
    description: 'Mutating immutable createdAt on profile update is rejected',
    actor: 'google_alice',
    operation: 'update',
    path: '/users/alice',
    expected: 'DENY',
  },
  {
    id: 'DD-09',
    description: 'Storing JSON string in messages field instead of native list is rejected',
    actor: 'google_alice',
    operation: 'create',
    path: '/users/alice/conversations/chat_json',
    expected: 'DENY',
  },
  {
    id: 'DD-10',
    description: 'Out-of-range temperature (> 2) on custom role is rejected',
    actor: 'google_alice',
    operation: 'create',
    path: '/users/alice/roles/role_bad_temp',
    expected: 'DENY',
  },
  {
    id: 'DD-11',
    description: 'Phone OTP verified owner can read and write own profile and conversations',
    actor: 'phone_otp_alice',
    operation: 'create',
    path: '/users/alice/conversations/chat_phone',
    expected: 'ALLOW',
  },
  {
    id: 'DD-12',
    description: 'Google/Email-Link verified owner can manage own conversations and roles',
    actor: 'google_alice',
    operation: 'update',
    path: '/users/alice/roles/role_1',
    expected: 'ALLOW',
  },
];
