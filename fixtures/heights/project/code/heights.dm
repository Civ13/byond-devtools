/world
	icon_size = 8
/area/zone

/obj/map_metadata
	icon = null
	invisibility = 101
	var/terrain_height_file = null
/obj/map_metadata/hills
	terrain_height_file = "maps/heights/hills.txt"

/turf/floor
	icon = 'icons/ground.dmi'
	icon_state = "plating"
/turf/floor/grass
	icon_state = "grass"
/turf/floor/dirt
	icon_state = "dirt"
/turf/floor/winter
	icon_state = "snow"
/turf/floor/beach/water
	icon_state = "water"
/turf/wall
	icon = 'icons/ground.dmi'
	icon_state = "wall"
/turf/wall/rockwall
	icon_state = "rock"

/obj/covers
	icon = 'icons/ground.dmi'
	icon_state = "boards"
	layer = 2.5
	var/wall = FALSE
/obj/covers/wood_wall
	icon_state = "boardwall"
	wall = TRUE
/obj/rock
	icon = 'icons/ground.dmi'
	icon_state = "pebble"
	layer = 3
