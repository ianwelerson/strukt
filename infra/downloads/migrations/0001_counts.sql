-- Daily download counts. One row per day, version, Mac type, kind, country and referring site;
-- each served file adds one to its row. No IP addresses or anything personal.
CREATE TABLE counts (
  day TEXT NOT NULL,                         -- YYYY-MM-DD, UTC
  version TEXT NOT NULL,                     -- 0.9.0-alpha.7
  arch TEXT NOT NULL,                        -- arm64 or x64
  kind TEXT NOT NULL CHECK (kind IN ('download', 'update')),  -- DMG or update ZIP
  country TEXT NOT NULL DEFAULT '',          -- two-letter code from Cloudflare, '' unknown
  referrer TEXT NOT NULL DEFAULT '',         -- the referring site's host, '' none
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, version, arch, kind, country, referrer)
) WITHOUT ROWID;

CREATE INDEX counts_version ON counts (version);
