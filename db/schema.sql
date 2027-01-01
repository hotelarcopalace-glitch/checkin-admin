CREATE TABLE IF NOT EXISTS sms_messages (
  id          BIGSERIAL PRIMARY KEY,
  recipient   TEXT        NOT NULL,
  guest_name  TEXT,
  message     TEXT        NOT NULL,
  status      TEXT        NOT NULL DEFAULT 'queued',
  provider    TEXT,
  template    TEXT,
  segments    INTEGER     NOT NULL DEFAULT 1,
  cost        NUMERIC(10,4) NOT NULL DEFAULT 0,
  error       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at     TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS sms_messages_created_at_idx ON sms_messages (created_at DESC);
CREATE INDEX IF NOT EXISTS sms_messages_status_idx     ON sms_messages (status);
CREATE INDEX IF NOT EXISTS sms_messages_recipient_idx  ON sms_messages (recipient);

-- Source IP of the gateway that called SMSInsert (added with the new list design).
ALTER TABLE sms_messages ADD COLUMN IF NOT EXISTS source_ip TEXT;


-- ---------------------------------------------------------------------------
-- Guest-facing login + push notifications
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS app_users (
  id            BIGSERIAL PRIMARY KEY,
  mobile        TEXT        NOT NULL UNIQUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ
);

-- Guest profile: name + details they can edit for themselves.
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS name TEXT;
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS first_name TEXT;
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS last_name TEXT;
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS dob TEXT;
-- Optional password login, as a fallback when OTP delivery isn't available.
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS password_hash TEXT;

CREATE TABLE IF NOT EXISTS otp_codes (
  id         BIGSERIAL PRIMARY KEY,
  mobile     TEXT        NOT NULL,
  code       TEXT        NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS otp_codes_mobile_idx ON otp_codes (mobile, created_at DESC);

CREATE TABLE IF NOT EXISTS device_tokens (
  id           BIGSERIAL PRIMARY KEY,
  mobile       TEXT        NOT NULL,
  token        TEXT        NOT NULL UNIQUE,
  user_agent   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS device_tokens_mobile_idx ON device_tokens (mobile);
-- True when the token was registered from the installed app (standalone window), not a browser tab.
ALTER TABLE device_tokens ADD COLUMN IF NOT EXISTS installed BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS notification_log (
  id         BIGSERIAL PRIMARY KEY,
  sms_id     BIGINT,
  mobile     TEXT,
  token      TEXT,
  ok         BOOLEAN     NOT NULL DEFAULT FALSE,
  error      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS notification_log_created_idx ON notification_log (created_at DESC);


-- ---------------------------------------------------------------------------
-- Admin panel users (created in-panel). The env ADMIN_USERNAME /
-- ADMIN_PASSWORD_HASH login stays as a bootstrap / recovery account.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS admin_users (
  id            BIGSERIAL PRIMARY KEY,
  username      TEXT        NOT NULL UNIQUE,
  password_hash TEXT        NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ
);

-- A user with an sms_tag is a HOTEL login: it can only see SMS whose text
-- contains that tag (e.g. "@Arco Team"), and nothing else in the panel.
-- A user with a NULL/empty tag is a full super-admin.
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS sms_tag TEXT;


-- ---------------------------------------------------------------------------
-- Magic login links. checkin.exe calls POST /api/magic/create to mint a short
-- login URL (checkin.co.in/l/<token>) which it then puts inside the OTP SMS it
-- sends itself. Opening the link logs the guest in (sets the user cookie) and
-- lands them on /sms. The website only MINTS links — it never sends SMS.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS magic_links (
  token      TEXT        PRIMARY KEY,
  mobile     TEXT        NOT NULL,
  hotel_tag  TEXT,
  name       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS magic_links_mobile_idx ON magic_links (mobile);
CREATE INDEX IF NOT EXISTS magic_links_expires_idx ON magic_links (expires_at);


-- ---------------------------------------------------------------------------
-- BuildKhata — builder / construction project expense book. A small team
-- (~5 site staff) logs, per project, payment received + material purchase +
-- labour payment, and sees balance and category-wise totals. Shared data:
-- every logged-in user sees the same projects and entries.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS build_users (
  id            BIGSERIAL PRIMARY KEY,
  username      TEXT        NOT NULL UNIQUE,
  name          TEXT        NOT NULL,
  password_hash TEXT        NOT NULL,
  active        BOOLEAN     NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS build_projects (
  id         BIGSERIAL PRIMARY KEY,
  name       TEXT        NOT NULL,
  client     TEXT,
  archived   BOOLEAN     NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS build_entries (
  id         BIGSERIAL PRIMARY KEY,
  project_id BIGINT      NOT NULL REFERENCES build_projects(id) ON DELETE CASCADE,
  kind       TEXT        NOT NULL CHECK (kind IN ('IN','MAT','LAB')),
  category   TEXT,
  amount     NUMERIC(14,2) NOT NULL,
  entry_date DATE        NOT NULL,
  party      TEXT,
  note       TEXT,
  user_name  TEXT        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS build_entries_project_idx ON build_entries (project_id);
CREATE INDEX IF NOT EXISTS build_entries_date_idx    ON build_entries (entry_date DESC);

-- Which hotel / company the number belongs to. Free text: several owners can share one.
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS organization TEXT;

-- Sign-in / sign-out history per guest number.
CREATE TABLE IF NOT EXISTS user_activity (
  id         BIGSERIAL PRIMARY KEY,
  mobile     TEXT        NOT NULL,
  event      TEXT        NOT NULL,   -- login | logout | created
  method     TEXT,                   -- otp | password | magic_link | admin
  ip         TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS user_activity_mobile_idx ON user_activity (mobile, created_at DESC);

-- Shared (all serverless instances) request counters for login/OTP throttling.
CREATE TABLE IF NOT EXISTS rate_limits (
  key      TEXT PRIMARY KEY,
  count    INT         NOT NULL,
  reset_at TIMESTAMPTZ NOT NULL
);

-- Estimated total value of a BuildKhata project; drives the received % and expense % figures.
ALTER TABLE build_projects ADD COLUMN IF NOT EXISTS estimated_value NUMERIC(14,2);

-- BuildKhata logins: a mobile number per user, used to set or reset the password with an OTP.
-- An empty password_hash means "password not set yet" (nobody can sign in with it).
ALTER TABLE build_users ADD COLUMN IF NOT EXISTS mobile TEXT;

CREATE TABLE IF NOT EXISTS build_otps (
  id         BIGSERIAL PRIMARY KEY,
  username   TEXT        NOT NULL,
  mobile     TEXT        NOT NULL,
  code       TEXT        NOT NULL,
  attempts   INT         NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS build_otps_user_idx ON build_otps (username, created_at DESC);

-- What the SMS gateway answered for each OTP text we sent (never holds the login details).
CREATE TABLE IF NOT EXISTS sms_gateway_log (
  id         BIGSERIAL PRIMARY KEY,
  mobile     TEXT        NOT NULL,
  purpose    TEXT        NOT NULL,
  ok         BOOLEAN     NOT NULL,
  detail     TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- BuildKhata: admin / staff role; the first user created on an empty app is the admin.
ALTER TABLE build_users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'staff';

-- BuildKhata parties: suppliers (material) and labour names. Payments point at one, and the ledger is
-- every entry with that party_id.
CREATE TABLE IF NOT EXISTS build_parties (
  id         BIGSERIAL PRIMARY KEY,
  kind       TEXT        NOT NULL CHECK (kind IN ('SUP','LAB')),
  name       TEXT        NOT NULL,
  phone      TEXT,
  note       TEXT,
  active     BOOLEAN     NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS build_parties_kind_name_idx ON build_parties (kind, lower(name));

ALTER TABLE build_entries ADD COLUMN IF NOT EXISTS party_id BIGINT REFERENCES build_parties(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS build_entries_party_idx ON build_entries (party_id);

-- BuildKhata: deleting a project in the app only hides it (archived = TRUE). The admin panel lists hidden
-- projects and can restore them or erase them for good.
ALTER TABLE build_projects ADD COLUMN IF NOT EXISTS hidden_at TIMESTAMPTZ;
ALTER TABLE build_projects ADD COLUMN IF NOT EXISTS hidden_by TEXT;

-- Office Sync: a one-way, encrypted mirror of a hotel's CHECKIN data for a view-only office copy
-- (lib/sync-store.ts). The data itself is chunk files on disk (SYNC_DIR); this table only holds who
-- may push (hotel) and pull (office), as SHA-256 hashes of their tokens.
CREATE TABLE IF NOT EXISTS sync_hotels (
  id          TEXT PRIMARY KEY,
  name        TEXT        NOT NULL,
  setup_hash  TEXT,
  write_hash  TEXT,
  read_hash   TEXT,
  quota_mb    INTEGER     NOT NULL DEFAULT 1024,
  used_bytes  BIGINT      NOT NULL DEFAULT 0,
  files       INTEGER     NOT NULL DEFAULT 0,
  pushed_at   TIMESTAMPTZ,
  pulled_at   TIMESTAMPTZ,
  active      BOOLEAN     NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Owner phone app (checkin.co.in/owner): hash of the phones' read token, and when the hotel last sent its report summary.
ALTER TABLE sync_hotels ADD COLUMN IF NOT EXISTS mobile_hash TEXT;
ALTER TABLE sync_hotels ADD COLUMN IF NOT EXISTS summary_at  TIMESTAMPTZ;


-- Online quotations (checkin.co.in/quote): who asked for what, and the follow-up on each.
-- items keeps the modules, prices and wording as they were on that day, so the PDF never changes later.
CREATE TABLE IF NOT EXISTS quotations (
  id               BIGSERIAL PRIMARY KEY,
  token            TEXT          NOT NULL UNIQUE,
  name             TEXT          NOT NULL,
  contact_person   TEXT          NOT NULL DEFAULT '',
  address          TEXT          NOT NULL,
  city             TEXT          NOT NULL,
  mobile           TEXT          NOT NULL,
  email            TEXT          NOT NULL,
  items            JSONB         NOT NULL,
  total            NUMERIC(12,2) NOT NULL,
  gst              NUMERIC(12,2) NOT NULL,
  net              NUMERIC(12,2) NOT NULL,
  status           TEXT          NOT NULL DEFAULT 'new',
  follow_up_on     DATE,
  downloads        INTEGER       NOT NULL DEFAULT 0,
  last_download_at TIMESTAMPTZ,
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS quotation_notes (
  id           BIGSERIAL PRIMARY KEY,
  quotation_id BIGINT      NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
  note         TEXT        NOT NULL,
  created_by   TEXT        NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS quotation_notes_quotation_idx ON quotation_notes (quotation_id);
