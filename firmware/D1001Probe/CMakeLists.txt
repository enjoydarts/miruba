cmake_minimum_required(VERSION 3.16)
set(CMAKE_OBJECT_PATH_MAX 512)
if(NOT DEFINED ENV{MIRUBA_D1001_BSP})
    message(FATAL_ERROR "Set MIRUBA_D1001_BSP to the pinned Seeed reTerminal-D1001 checkout")
endif()
set(EXTRA_COMPONENT_DIRS "$ENV{MIRUBA_D1001_BSP}/components/esp32_p4_re_terminal_d1001")
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(miruba_d1001_probe)
# The pinned Seeed BSP calls esp_timer_get_time without including its header.
idf_component_get_property(bsp_lib esp32_p4_re_terminal_d1001 COMPONENT_LIB)
target_link_libraries(${bsp_lib} PRIVATE idf::esp_timer)
target_compile_options(${bsp_lib} PRIVATE -include esp_timer.h)

include("${CMAKE_CURRENT_LIST_DIR}/../platform/d1001/patch_touch.cmake")
