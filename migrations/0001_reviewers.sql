CREATE TABLE "reviewers" (
	"username" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"password_hash" text NOT NULL,
	CONSTRAINT "reviewers_name_unique" UNIQUE("name")
);
