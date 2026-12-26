CREATE TABLE IF NOT EXISTS "video_frame_embeddings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chunk_id" uuid NOT NULL,
	"model" text NOT NULL,
	"embedding" vector(768) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "video_frame_embeddings" DROP CONSTRAINT IF EXISTS "video_frame_embeddings_chunk_id_chunks_id_fk";--> statement-breakpoint
ALTER TABLE "video_frame_embeddings" ADD CONSTRAINT "video_frame_embeddings_chunk_id_chunks_id_fk" FOREIGN KEY ("chunk_id") REFERENCES "public"."chunks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "video_frame_embeddings_chunk_id_unique" ON "video_frame_embeddings" USING btree ("chunk_id");