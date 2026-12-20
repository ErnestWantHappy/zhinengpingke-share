-- 保留全部旧 JSON 字段与旧表，只增量建立稳定教师实体表。
CREATE TABLE IF NOT EXISTS teachers (id VARCHAR(128) PRIMARY KEY, owner VARCHAR(128) NOT NULL, created VARCHAR(32) NOT NULL, body JSON NOT NULL, INDEX owner_created(owner,created)) CHARACTER SET utf8mb4;
