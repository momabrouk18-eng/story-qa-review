# Demo story

Create this story in any Jira Cloud site (a free personal site works) to try the workflow without real project data.

**Summary:** Lock account after repeated failed logins

**Description:**

As a registered user, I want my account to be locked after several failed login attempts, so that nobody can guess my password.

## Acceptance Criteria

### 1. Failed attempts
- A login with a wrong password counts as a failed attempt.
- The maximum number of failed attempts is configurable. The initial value is **5**.

### 2. Lock
- When the user reaches the maximum, the account is locked for a configurable period (initially **30 minutes**).
- While locked, the login button is disabled and a message shows when the user can try again.
- The user can reset the password from the lock message.

### 3. Notifications
- The user receives an email when the account is locked.
- Support admins receive an email with the user's name, email and the time of each failed attempt.

### 4. Unlock
- When the period ends, the user can log in again.

**Comment to add (by the BA), to see the workflow skip answered questions:**

> Only wrong-password attempts count. Unknown emails do not count. The counter resets after a successful login.
