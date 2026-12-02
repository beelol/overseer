/* Test stand-in for a cargo test output filter, written for Overseer's tests.
 * `rtk-standin pipe --filter cargo-test` reads cargo test output on stdin and prints it without
 * the per-test "... ok" lines; anything that is not a successful run is printed unchanged. */
#include <stdio.h>
#include <string.h>
#include <stdlib.h>

int main(int argc, char **argv) {
    if (argc != 4 || strcmp(argv[1], "pipe") || strcmp(argv[2], "--filter") || strcmp(argv[3], "cargo-test")) {
        fprintf(stderr, "usage: rtk-standin pipe --filter cargo-test\n");
        return 2;
    }
    size_t cap = 1 << 16, len = 0;
    char *in = malloc(cap);
    size_t n;
    while (in && (n = fread(in + len, 1, cap - len, stdin)) > 0) {
        len += n;
        if (len == cap) in = realloc(in, cap *= 2);
    }
    if (!in) return 1;
    int ok = 0;
    for (size_t i = 0; i + 16 <= len; i++) if (!memcmp(in + i, "test result: ok.", 16)) { ok = 1; break; }
    if (!ok) { fwrite(in, 1, len, stdout); return 0; }
    size_t start = 0;
    for (size_t i = 0; i <= len; i++) {
        if (i == len || in[i] == '\n') {
            size_t l = i - start;
            const char *line = in + start;
            int drop = l >= 12 && !memcmp(line, "test ", 5) && !memcmp(line + l - 7, " ... ok", 7);
            if (!drop && (i < len || l > 0)) { fwrite(line, 1, l, stdout); if (i < len) fputc('\n', stdout); }
            start = i + 1;
        }
    }
    return 0;
}
