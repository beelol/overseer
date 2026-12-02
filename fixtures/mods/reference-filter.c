#include <fcntl.h>
#include <stdio.h>
#include <unistd.h>

int main(void) {
    unsigned char input[1024 * 1024];
    size_t used = 0;
    while (used < sizeof input) {
        size_t count = fread(input + used, 1, sizeof input - used, stdin);
        used += count;
        if (count == 0) break;
    }
    if (ferror(stdin)) return 1;
    if (used > 0 && input[0] == 'H') {
        int fd = open("executed", O_WRONLY | O_CREAT | O_EXCL, 0600);
        if (fd < 0 || write(fd, "once", 4) != 4 || close(fd) != 0) return 3;
        for (int i = 0; i < 10000 && access("release", F_OK) != 0; ++i) usleep(1000);
        if (access("release", F_OK) != 0) return 4;
    }
    return fwrite(input, 1, used, stdout) == used ? 0 : 2;
}
