CREATE TABLE traffic_budget_day (
  api TEXT NOT NULL CHECK(api IN ('routing','incidents')),
  day_s INTEGER NOT NULL,
  reserved INTEGER NOT NULL CHECK(reserved >= 0),
  PRIMARY KEY(api, day_s)
) WITHOUT ROWID;

CREATE TABLE traffic_budget_monthly (
  api TEXT NOT NULL CHECK(api IN ('routing','incidents')),
  billing_month TEXT NOT NULL,
  reserved INTEGER NOT NULL CHECK(reserved >= 0),
  PRIMARY KEY(api, billing_month)
) WITHOUT ROWID;

CREATE TABLE traffic_dispatch (
  api TEXT NOT NULL CHECK(api IN ('routing','incidents')),
  target_id TEXT NOT NULL,
  slot_s INTEGER NOT NULL,
  reserved_s INTEGER NOT NULL,
  PRIMARY KEY(api, target_id, slot_s)
) WITHOUT ROWID;
CREATE INDEX traffic_dispatch_recent ON traffic_dispatch(api, target_id, reserved_s DESC);
CREATE INDEX traffic_dispatch_expiry ON traffic_dispatch(reserved_s);

CREATE TABLE traffic_cooldown (
  api TEXT PRIMARY KEY CHECK(api IN ('routing','incidents')),
  retry_after_s INTEGER NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0,1))
) WITHOUT ROWID;

CREATE TABLE traffic_global_qps (
  api TEXT NOT NULL CHECK(api IN ('routing','incidents')),
  second_s INTEGER NOT NULL,
  PRIMARY KEY(api, second_s)
) WITHOUT ROWID;
CREATE INDEX traffic_qps_expiry ON traffic_global_qps(second_s);

CREATE TRIGGER traffic_dispatch_account AFTER INSERT ON traffic_dispatch BEGIN
  INSERT INTO traffic_budget_day(api,day_s,reserved)
    VALUES(new.api,(new.reserved_s/86400)*86400,1)
    ON CONFLICT(api,day_s) DO UPDATE SET reserved=reserved+1;
  INSERT INTO traffic_budget_monthly(api,billing_month,reserved)
    VALUES(new.api,strftime('%Y-%m',new.reserved_s,'unixepoch'),1)
    ON CONFLICT(api,billing_month) DO UPDATE SET reserved=reserved+1;
  INSERT INTO traffic_global_qps(api,second_s) VALUES(new.api,new.reserved_s);
END;
