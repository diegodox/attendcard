CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER,
  date DATE,
  status TEXT CHECK(status IN ('attend', 'absent')),
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(member_id) REFERENCES members(id),
  UNIQUE(member_id, date)
);

CREATE TABLE IF NOT EXISTS member_defaults (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER,
  day_of_week INTEGER CHECK(day_of_week IN (1,2,3,4,5)),
  default_status TEXT CHECK(default_status IN ('attend', 'absent') OR default_status IS NULL),
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(member_id) REFERENCES members(id),
  UNIQUE(member_id, day_of_week)
);

-- Seed default members
INSERT OR IGNORE INTO members (name) VALUES
  ('田中'), ('佐藤'), ('鈴木'), ('高橋'), ('渡辺');

-- Ensure all members have default settings for all weekdays
INSERT OR IGNORE INTO member_defaults (member_id, day_of_week, default_status)
SELECT m.id, d.day_of_week, NULL
FROM members m
CROSS JOIN (
  SELECT 1 AS day_of_week UNION SELECT 2 UNION SELECT 3 UNION SELECT 4 UNION SELECT 5
) d;
