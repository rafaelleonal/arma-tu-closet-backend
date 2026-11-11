-- Solo desarrollo y CI. En Supabase el rol se crea una vez, con una contraseña
-- generada y guardada en Secret Manager (ver README).
CREATE ROLE outfit_app LOGIN PASSWORD 'outfit_app';
CREATE DATABASE outfit_test;
