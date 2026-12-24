-- 只创建被实际实验 DDL 引用的最小父行，不复制生产数据。
CREATE FUNCTION public.app_rls_bypass() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
CREATE TABLE spaces(id text PRIMARY KEY);
CREATE TABLE "user"(id text PRIMARY KEY);
CREATE TABLE bots(id text PRIMARY KEY);
CREATE TABLE routines(id text PRIMARY KEY);
CREATE TABLE runs(id text PRIMARY KEY);
CREATE TABLE tasks(id text PRIMARY KEY);
CREATE TABLE external_effects(id text PRIMARY KEY);
CREATE TABLE space_members(id text PRIMARY KEY, "spaceId" text, "userId" text);
CREATE TABLE threads(id text PRIMARY KEY, "spaceId" text, "memberUserId" text, "memberBotId" text);
INSERT INTO spaces VALUES('s');
INSERT INTO "user" VALUES('u');
INSERT INTO bots VALUES('bot');
INSERT INTO tasks VALUES('root');
INSERT INTO runs VALUES('r'),('child'),('later');
INSERT INTO threads VALUES('t','s','u','bot');
INSERT INTO space_members VALUES('m','s','u');
