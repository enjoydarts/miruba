CREATE TRIGGER vix_observation_revision_insert AFTER INSERT ON meta
WHEN NEW.k='vix_observation' BEGIN
  UPDATE meta SET v=CAST(CAST(v AS INTEGER)+1 AS TEXT) WHERE k='source_revision';
END;

CREATE TRIGGER vix_observation_revision_update AFTER UPDATE ON meta
WHEN NEW.k='vix_observation' AND OLD.v<>NEW.v BEGIN
  UPDATE meta SET v=CAST(CAST(v AS INTEGER)+1 AS TEXT) WHERE k='source_revision';
END;
