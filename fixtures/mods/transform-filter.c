#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(void) {
    char *input = malloc(1024 * 1024 + 1);
    if (!input) return 2;
    size_t used = fread(input, 1, 1024 * 1024, stdin);
    input[used] = 0;
    if (strstr(input, "\\\"mode\\\":\\\"malformed\\\"") || strstr(input, "\"mode\":\"malformed\"")) {
        fputs("not-json", stdout); free(input); return 0;
    }
    if (strstr(input, "\\\"mode\\\":\\\"larger\\\"") || strstr(input, "\"mode\":\"larger\"")) {
        fputs("{\"v\":1,\"text\":\"", stdout);
        for (int i = 0; i < 900000; ++i) fputc('x', stdout);
        fputs("\",\"preserved\":[]}", stdout); free(input); return 0;
    }
    if (strstr(input, "\\\"mode\\\":\\\"timeout\\\"") || strstr(input, "\"mode\":\"timeout\"")) sleep(13);
    fputs("{\"v\":1,\"text\":\"120 tests passed; 3 skipped\\nwarning: keep this café λ warning\\ntest result: ok. 120 passed; 0 failed; 3 skipped\",\"preserved\":[\"warning: keep this café λ warning\",\"test result: ok. 120 passed; 0 failed; 3 skipped\"]}", stdout);
    free(input);
    return 0;
}
