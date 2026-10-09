# Security Remediation Checklist

## Executive Summary
This document outlines prioritized security issues discovered in the Rook codebase and concrete remediation steps. The issues range from **Critical** (PII exposure) to **Low** (placeholder identifiers).

---

## 🔴 CRITICAL PRIORITY

### 1. Employee PII Stored in Plaintext by Default
**Status:** ❌ Not Fixed  
**Severity:** CRITICAL  
**Risk Level:** Data Breach – Salary, National ID, Passport, DOB exposed  
**Affected Files:**
- `backend/app/settings.py` (lines 29-35)
- `backend/app/pii.py` (lines 1-8)
- `backend/app/main.py` (lines 52-54)

**Current Behavior:**
- `PII_ENCRYPTION_KEY` defaults to empty string (`""`)
- When not configured, employee PII is stored in plaintext columns
- Comment explicitly states: *"With no key configured the feature is off"*
- PII masking is disabled by default (`pii_masking: bool = False`)

**Required Fix:**
```python
# backend/app/settings.py
- pii_encryption_key: str = ""
+ pii_encryption_key: str = ""  # MUST be set for production
- pii_masking: bool = False
+ pii_masking: bool = True  # Enable by default; override only in dev

# backend/app/main.py (lifespan)
- if not vault.enabled and settings.environment.strip().lower() not in {"development", "test"}:
-     logger.warning("PII_ENCRYPTION_KEY is not set: employee personal data is stored unencrypted")
+ if not vault.enabled and settings.environment.strip().lower() not in {"development", "test"}:
+     raise RuntimeError("PII_ENCRYPTION_KEY must be set in production. Refusing to start.")
```

**Implementation Steps:**
1. Generate a strong Fernet key: `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`
2. Set `PII_ENCRYPTION_KEY` in your `.env` or deployment secrets (do NOT commit)
3. Enable `PII_MASKING=true` in production
4. Change the warning to a RuntimeError to block startup without the key
5. Test with the PII encryption module to ensure decryption works
6. Document the key generation and rotation process

**Validation:**
- Confirm startup fails if `PII_ENCRYPTION_KEY` is missing in non-dev environments
- Verify employee GET endpoints mask or blank salary, DOB, national_id, passport_number
- Confirm `/employees/{id}/pii` endpoint (owner/admin only) requires auth and returns unmasked values

**Timeline:** Fix **Immediately** before any production deployment

---

## 🟠 HIGH PRIORITY

### 2. Insecure Default JWT Secret
**Status:** ❌ Not Fixed  
**Severity:** HIGH  
**Risk Level:** Unauthorized Token Forgery  
**Affected Files:**
- `backend/app/settings.py` (line 45)
- `backend/app/auth.py` (lines 29-31, 59-66)

**Current Behavior:**
- Default JWT secret is hardcoded: `jwt_secret: str = "change-me-before-production"`
- Guard function only rejects this **in non-development environments** (line 79-86)
- If `JWT_SECRET` env var is not set, production falls back to the default
- Uses HS256 (symmetric signing), so the secret is critical

**Required Fix:**
```python
# backend/app/settings.py
- jwt_secret: str = "change-me-before-production"
+ jwt_secret: str = ""  # Empty default; must be overridden

# backend/app/main.py (lifespan)
- ensure_safe_jwt_secret(settings)
+ # Make this mandatory for all environments
+ if not settings.jwt_secret or len(settings.jwt_secret) < 32:
+     raise RuntimeError(
+         "JWT_SECRET must be set and at least 32 characters. "
+         "Generate one with: python -c 'import secrets; print(secrets.token_hex(32))'"
+     )
```

**Implementation Steps:**
1. Generate a cryptographically secure 32+ character JWT secret: `python -c "import secrets; print(secrets.token_hex(32))"`
2. Set `JWT_SECRET` in all deployment environments (.env, CI/CD, K8s secrets, etc.)
3. Change `ensure_safe_jwt_secret()` to raise an error for **all** environments, not just non-dev
4. Remove the hardcoded placeholder entirely
5. Rotate the JWT secret periodically (e.g., quarterly) and update deployment configs
6. Document secret management in SECURITY.md

**Validation:**
- Confirm app refuses to start if `JWT_SECRET` is missing or < 32 characters
- Verify tokens signed with the new secret are valid
- Test that tokens cannot be forged with the old placeholder

**Timeline:** Fix **Immediately** – this is as critical as PII encryption

---

### 3. Firebase API Keys Hardcoded in Source Control
**Status:** ❌ Not Fixed  
**Severity:** HIGH  
**Risk Level:** Project Enumeration, Client Credential Abuse  
**Affected Files:**
- `lib/firebase_options.dart` (lines 43-89)
- `android/app/google-services.json` (entire file)

**Current Behavior:**
- Firebase web/Android/iOS/macOS/Windows client keys are committed to the repo
- Project ID: `rook-51d26`
- Web API Key: `AIzaSyDgQtTqJLWyEE9sA4hrLnHJ5iwCZrGuo5c`
- Android API Key: `AIzaSyBfbDZ0qQa1ZwpPaR6VUAFtu665RCPHCIU`
- These are discoverable in public GitHub history

**Why This Matters:**
- Client keys are meant to be distributed (unlike server secrets), but they're still credentials
- Committed keys make it impossible to rotate without repo history rewrite
- Project ID and API keys can be enumerated, leaked, or abused to access Firebase config
- Anyone with the key can attempt abuse at scale (DOS, quota exhaustion, etc.)

**Required Fix:**

**Option A: Generate Firebase Keys at Build Time (Recommended)**
```dart
// lib/firebase_options.dart – Use environment substitution
class DefaultFirebaseOptions {
  static FirebaseOptions get currentPlatform {
    // Load from environment or secure storage
    const webApiKey = String.fromEnvironment('FIREBASE_WEB_API_KEY');
    const projectId = String.fromEnvironment('FIREBASE_PROJECT_ID');
    // ... use env vars instead of hardcoded values
  }
}
```

Build with:
```bash
flutter build apk --dart-define=FIREBASE_WEB_API_KEY=$YOUR_KEY \
                   --dart-define=FIREBASE_PROJECT_ID=$YOUR_PROJECT
```

**Option B: Use FlutterFire CLI Properly**
- Re-run `flutterfire configure` to regenerate the files (they'll still have keys, but this ensures they're current)
- Add `android/app/google-services.json` and `lib/firebase_options.dart` to `.gitignore`
- Generate the files in CI/CD at build time using stored secrets

**Option C: Immediate Containment**
```bash
# Remove from git history
git filter-branch --tree-filter 'rm -f lib/firebase_options.dart android/app/google-services.json' HEAD

# Add to .gitignore
echo "lib/firebase_options.dart" >> .gitignore
echo "android/app/google-services.json" >> .gitignore

# Force push (coordinate with team)
git push origin --force
```

**Implementation Steps:**
1. **Rotate Firebase Keys Immediately:**
   - Go to Firebase Console → Project Settings
   - Regenerate all API keys (Web, Android, iOS, etc.)
   - Update all deployed apps with new keys

2. **Remove From Git History:**
   ```bash
   git filter-branch --tree-filter 'rm -f lib/firebase_options.dart android/app/google-services.json' HEAD
   git push origin --force
   ```

3. **Add to .gitignore:**
   ```bash
   cat >> .gitignore << 'EOF'
   # Firebase
   lib/firebase_options.dart
   android/app/google-services.json
   ios/Runner/GoogleService-Info.plist
   macos/Runner/GoogleService-Info.plist
   windows/firebase.json
   EOF
   ```

4. **Set Up Build-Time Secret Injection:**
   - Store Firebase config in CI/CD secrets (GitHub Actions, GitLab CI, etc.)
   - Generate files at build time from environment variables
   - Example: `.github/workflows/build.yml` with `--dart-define` flags

5. **Document:**
   - Create `FIREBASE_SETUP.md` explaining local setup
   - Developers run: `flutterfire configure` locally (interactive)
   - Generated files are `.gitignored` and never committed

**Validation:**
- Confirm `git log` no longer shows Firebase keys
- Verify `lib/firebase_options.dart` is in `.gitignore`
- Test that build succeeds with new rotated keys
- Verify old keys no longer work (Firebase should reject them)

**Timeline:** Fix **Within 24–48 hours** – rotate keys first, clean history second

---

## 🟡 MEDIUM PRIORITY

### 4. Generic Firebase Package Name in Android Config
**Status:** ❌ Not Fixed  
**Severity:** MEDIUM  
**Risk Level:** Identity Confusion, Build Misconfiguration  
**Affected Files:**
- `android/app/google-services.json` (line 12)

**Current Behavior:**
- Package name is `com.example.business_saas`
- This is a placeholder name, not production-ready
- Makes it ambiguous which app this build is for

**Required Fix:**
```json
// android/app/google-services.json
"android_client_info": {
  "package_name": "com.rook.app"  // or your actual package name
}
```

**Implementation Steps:**
1. Define the actual package name (e.g., `com.rook.app` or company-specific)
2. Update `android/app/build.gradle`:
   ```gradle
   android {
     namespace "com.rook.app"  // Update applicationId
     ...
   }
   ```
3. Update Firebase Console to match the new package name
4. Re-run `flutterfire configure` to regenerate with correct package name
5. Update CI/CD builds to use the correct package name

**Validation:**
- Confirm `flutter pub get` finds no package naming conflicts
- Build APK/AAB with correct package name
- Verify Google Play/Firebase Console reflects the real package name

**Timeline:** Fix **Before public release** (coordinate with team's package naming strategy)

---

### 5. CORS Defaults Allow Localhost Development
**Status:** ⚠️ Partially Mitigated  
**Severity:** MEDIUM  
**Risk Level:** Development/Staging Misconfiguration  
**Affected Files:**
- `backend/app/settings.py` (line 49)
- `backend/app/main.py` (lines 82-93)

**Current Behavior:**
```python
cors_origins: str = "http://localhost:3000,http://localhost:8080"
# Then in main.py:
if not origins or "*" in get_settings().cors_origins or get_settings().environment == "development":
    origins = ["*"]
```

- If `CORS_ORIGINS` is not set OR environment is "development", CORS is set to `*` (allow all)
- This is dangerous if a "development" instance is exposed to the internet

**Required Fix:**
```python
# backend/app/settings.py
# Add validation
@field_validator('cors_origins')
def validate_cors_origins(cls, v: str, info):
    if not v.strip():
        raise ValueError("CORS_ORIGINS must be explicitly configured; wildcards are only allowed in development")
    return v

# backend/app/main.py
origins = get_settings().cors_origin_list
if not origins:
    if settings.environment == "development":
        origins = ["*"]
        logger.warning("CORS set to * in development mode. Never expose this to production.")
    else:
        raise RuntimeError("CORS_ORIGINS must be set for production")
elif "*" in origins:
    if settings.environment != "development":
        raise RuntimeError("Wildcard CORS is only allowed in development")
```

**Implementation Steps:**
1. Set explicit `CORS_ORIGINS` in all non-dev environments
   - Staging: `CORS_ORIGINS=https://staging-app.rook.com,https://staging.api.rook.com`
   - Production: `CORS_ORIGINS=https://app.rook.com,https://api.rook.com`
2. Add validation to block misconfiguration
3. Log a warning when wildcard is active
4. Test that requests from unlisted origins are rejected with 403

**Validation:**
- Confirm `curl -H "Origin: https://evil.com" ... -v` returns 403 Forbidden
- Confirm legitimate origins work normally
- Verify error logs show CORS rejections

**Timeline:** Fix **Before staging/production deployment**

---

## 🔵 LOW PRIORITY (Polish & Best Practices)

### 6. Document Security Model in README
**Status:** ❌ Not Created  
**Severity:** LOW  
**Risk Level:** Operational Confusion  

**Required Fix:**
Create `SECURITY.md` at repo root with:
- How to set up secrets locally
- Secret rotation procedures
- Key generation commands
- Deployment security checklist
- Incident response steps

**Template:**
```markdown
# Security Setup

## Environment Variables (Production)

### Required
- `JWT_SECRET` (32+ chars, e.g., `python -c "import secrets; print(secrets.token_hex(32))"`)
- `PII_ENCRYPTION_KEY` (Fernet key, e.g., `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`)
- `TURSO_AUTH_TOKEN` (database auth)

### Optional
- `CORS_ORIGINS` (default: localhost)
- `PII_MASKING` (default: true)
- `AXIOM_TOKEN` (logging)

## Firebase Setup

1. Run `flutterfire configure` locally
2. Generated files are in `.gitignore`
3. CI/CD uses `--dart-define` to inject keys at build time

## Secret Rotation

### JWT Secret
1. Generate new secret: `python -c "import secrets; print(secrets.token_hex(32))"`
2. Update deployment config
3. Old tokens remain valid until expiry (default: 15 min access, 30 day refresh)
4. No deployment restart required

### PII Encryption
1. Generate new Fernet key
2. Update `PII_ENCRYPTION_KEY`
3. Re-encrypt all employee records (utility script TBD)
4. Monitor for decryption errors

## Incident Response

See [INCIDENT_RESPONSE.md](./INCIDENT_RESPONSE.md)
```

**Timeline:** Create **Before public release**

---

## Summary Table

| Issue | Severity | Status | Timeline | Owner |
|-------|----------|--------|----------|-------|
| **PII Plaintext Default** | 🔴 CRITICAL | Not Fixed | Immediately | Backend |
| **JWT Secret Default** | 🟠 HIGH | Not Fixed | Immediately | Backend |
| **Firebase Keys in Source** | 🟠 HIGH | Not Fixed | 24–48h | Frontend + DevOps |
| **Generic Package Name** | 🟡 MEDIUM | Not Fixed | Before release | Frontend |
| **CORS Misconfiguration** | 🟡 MEDIUM | Partial | Before staging | Backend |
| **Security Documentation** | 🔵 LOW | Not Created | Before release | Team |

---

## Next Steps

1. **Immediate (Today):**
   - [ ] Create GitHub issues for each critical/high item
   - [ ] Generate new JWT_SECRET and PII_ENCRYPTION_KEY
   - [ ] Rotate Firebase keys

2. **This Week:**
   - [ ] Implement PII encryption enforcement in `backend/app/main.py`
   - [ ] Update settings validation
   - [ ] Clean Firebase keys from git history
   - [ ] Add `.gitignore` entries

3. **Before Production:**
   - [ ] Set up CI/CD secrets injection
   - [ ] Test all secret rotation procedures
   - [ ] Write and review SECURITY.md
   - [ ] Deploy with new secrets to staging
   - [ ] Audit production environment variables

---

## Review Checklist

- [ ] All environment secrets are set and validated at startup
- [ ] PII is encrypted and masked by default in production
- [ ] Firebase keys are rotated and not in source control
- [ ] CORS is explicitly configured for each environment
- [ ] Secrets are never logged or exposed in error messages
- [ ] Team understands secret rotation procedures
- [ ] Incident response plan is documented and tested

---

**Generated:** 2026-10-09  
**Review Cycle:** Quarterly  
**Last Updated:** 2026-10-09
