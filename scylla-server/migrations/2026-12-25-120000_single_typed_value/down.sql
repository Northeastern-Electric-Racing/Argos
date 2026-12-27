ALTER TABLE "data" DROP CONSTRAINT "data_one_value";
ALTER TABLE "data" ADD COLUMN "values" REAL[];
-- ints become floats, the only type the array held
UPDATE "data" SET "values" = ARRAY[COALESCE("float_value", "int_value"::REAL)];
ALTER TABLE "data" ALTER COLUMN "values" SET NOT NULL;
ALTER TABLE "data" DROP COLUMN "float_value", DROP COLUMN "int_value";
