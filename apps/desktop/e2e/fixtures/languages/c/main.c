#include <stdio.h>

int add(int a, int b) { return a + b; }

int main(void) {
  const char *name = "strukt";
  int n = name;
  printf("%d\n", add(1, 2));
  return 0;
}
