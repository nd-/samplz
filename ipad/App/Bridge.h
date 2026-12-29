// The functions of rust/src/lib.rs. Every char * returned goes to proto_free.
char *proto_init(const char *database);
char *proto_scan(const char *folder);
char *proto_restore(const char *old_path, const char *new_path);
char *proto_files(const char *folder);
char *proto_play(const char *file);
void proto_stop(void);
void proto_free(char *text);
