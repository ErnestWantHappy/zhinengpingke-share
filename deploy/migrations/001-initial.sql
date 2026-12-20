-- 仅供审核；必须由管理员确认连接的是独立 teaching_review 库。
-- 不创建数据库/用户，不包含DROP、TRUNCATE或既有平台表。
CREATE TABLE IF NOT EXISTS `users` (
  id VARCHAR(128) PRIMARY KEY,
  owner VARCHAR(128) NOT NULL,
  created VARCHAR(32) NOT NULL,
  body JSON NOT NULL,
  INDEX owner_created(owner,created)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4;

CREATE TABLE IF NOT EXISTS `sessions` (
  id VARCHAR(128) PRIMARY KEY,
  owner VARCHAR(128) NOT NULL,
  created VARCHAR(32) NOT NULL,
  body JSON NOT NULL,
  INDEX owner_created(owner,created)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4;

CREATE TABLE IF NOT EXISTS `teachers` (
  id VARCHAR(128) PRIMARY KEY,
  owner VARCHAR(128) NOT NULL,
  created VARCHAR(32) NOT NULL,
  body JSON NOT NULL,
  INDEX owner_created(owner,created)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4;

CREATE TABLE IF NOT EXISTS `lessons` (
  id VARCHAR(128) PRIMARY KEY,
  owner VARCHAR(128) NOT NULL,
  created VARCHAR(32) NOT NULL,
  body JSON NOT NULL,
  INDEX owner_created(owner,created)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4;

CREATE TABLE IF NOT EXISTS `files` (
  id VARCHAR(128) PRIMARY KEY,
  owner VARCHAR(128) NOT NULL,
  created VARCHAR(32) NOT NULL,
  body JSON NOT NULL,
  INDEX owner_created(owner,created)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4;

CREATE TABLE IF NOT EXISTS `templates` (
  id VARCHAR(128) PRIMARY KEY,
  owner VARCHAR(128) NOT NULL,
  created VARCHAR(32) NOT NULL,
  body JSON NOT NULL,
  INDEX owner_created(owner,created)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4;

CREATE TABLE IF NOT EXISTS `tasks` (
  id VARCHAR(128) PRIMARY KEY,
  owner VARCHAR(128) NOT NULL,
  created VARCHAR(32) NOT NULL,
  body JSON NOT NULL,
  INDEX owner_created(owner,created)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4;

CREATE TABLE IF NOT EXISTS `reports` (
  id VARCHAR(128) PRIMARY KEY,
  owner VARCHAR(128) NOT NULL,
  created VARCHAR(32) NOT NULL,
  body JSON NOT NULL,
  INDEX owner_created(owner,created)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4;

CREATE TABLE IF NOT EXISTS `revisions` (
  id VARCHAR(128) PRIMARY KEY,
  owner VARCHAR(128) NOT NULL,
  created VARCHAR(32) NOT NULL,
  body JSON NOT NULL,
  INDEX owner_created(owner,created)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4;

CREATE TABLE IF NOT EXISTS `audits` (
  id VARCHAR(128) PRIMARY KEY,
  owner VARCHAR(128) NOT NULL,
  created VARCHAR(32) NOT NULL,
  body JSON NOT NULL,
  INDEX owner_created(owner,created)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4;

CREATE TABLE IF NOT EXISTS `usage` (
  id VARCHAR(128) PRIMARY KEY,
  owner VARCHAR(128) NOT NULL,
  created VARCHAR(32) NOT NULL,
  body JSON NOT NULL,
  INDEX owner_created(owner,created)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4;

CREATE TABLE IF NOT EXISTS `syncs` (
  id VARCHAR(128) PRIMARY KEY,
  owner VARCHAR(128) NOT NULL,
  created VARCHAR(32) NOT NULL,
  body JSON NOT NULL,
  INDEX owner_created(owner,created)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4;

