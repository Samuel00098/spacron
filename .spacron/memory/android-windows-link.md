# Windows Android emulator linking

On this Windows machine NDK 27.1 used the DOS short name CLANG_~1.EXE for clang++ and the x86_64 debug links for app and expo-modules-core failed with undefined operator new/delete and std::__ndk1 symbols. Adding -lc++_shared after $LINK_LIBRARIES in both generated .cxx/Debug/<hash>/x86_64/CMakeFiles/rules.ninja linker commands and rerunning :app:assembleDebug succeeded. CMake regeneration can discard this local workaround. See [[mobile-companion-plan]].
