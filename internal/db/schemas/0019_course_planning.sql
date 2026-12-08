ALTER TABLE courses
    ADD COLUMN keep_for_next_block boolean NOT NULL DEFAULT false,
    ADD COLUMN review_status text NOT NULL DEFAULT 'Not reviewed'
        CHECK (review_status IN ('Not reviewed', 'Pending', 'Approved', 'Declined'));
