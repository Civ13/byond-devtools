/world
	icon_size = 8
/area/zone

/decl/flooring
	var/name = "floor"
	var/icon
	var/icon_base
	var/flags
	var/tier = 0
	var/liquid = FALSE
/decl/flooring/grass
	name = "grass"
	icon = 'icons/floors.dmi'
	icon_base = "grass"
	flags = TURF_HAS_EDGES
	tier = 5
/decl/flooring/moss
	name = "moss"
	icon = 'icons/floors.dmi'
	icon_base = "moss"
	flags = TURF_HAS_EDGES | TURF_HAS_CORNERS
	tier = 6
/decl/flooring/carpet
	name = "carpet"
	icon = 'icons/floors.dmi'
	icon_base = "carpet"
	flags = TURF_HAS_EDGES | TURF_HAS_CORNERS | SMOOTH_ONLY_WITH_ITSELF
/decl/flooring/sand
	name = "sand"
	icon = 'icons/beach.dmi'
	icon_base = "sand"
	flags = TURF_HAS_EDGES
	tier = 3
/decl/flooring/water
	name = "shallow water"
	icon = 'icons/beach.dmi'
	icon_base = "seashallow"
	flags = TURF_HAS_EDGES
	tier = 2
	liquid = TRUE

/turf/wall
	icon = 'icons/floors.dmi'
	icon_state = "wall"
/turf/floor
	icon = 'icons/floors.dmi'
	icon_state = "plating"
	var/initial_flooring
	var/set_update_icon
/turf/floor/grass
	icon_state = "grass"
	initial_flooring = /decl/flooring/grass
/turf/floor/moss
	icon_state = "moss"
	initial_flooring = /decl/flooring/moss
/turf/floor/carpet
	icon_state = "carpet"
	initial_flooring = /decl/flooring/carpet
/turf/floor/beach
	icon = 'icons/beach.dmi'
/turf/floor/beach/sand
	icon_state = "sand"
	initial_flooring = /decl/flooring/sand
/turf/floor/beach/water
	icon_state = "seashallow"
	initial_flooring = /decl/flooring/water

/obj/structure/sewer_piece
	icon = 'icons/sewers.dmi'
	layer = 2.03
/obj/structure/sewer_piece/proc/sewer_update_icon()
	return
/obj/structure/sewer_piece/cesspit
	icon_state = "cesspit"
/obj/structure/sewer_piece/drain
	icon_state = "drain0"
	var/junction_prefix = "drain"
	var/clogged = FALSE
/obj/structure/sewer_piece/drain/sewer_update_icon()
	return
/obj/structure/sewer_piece/drain/ditch
	icon_state = "ditch0"
	junction_prefix = "ditch"
/obj/structure/sewer_piece/drain/floor
	icon_state = "floor_drain"
/obj/structure/sewer_piece/drain/floor/sewer_update_icon()
	return
/obj/structure/sink/well
	icon = 'icons/sewers.dmi'
	icon_state = "well"

/obj/structure/aqueduct
	icon = 'icons/aqueducts.dmi'
	icon_state = "channel0"
	layer = 2.1
	var/junction_prefix = "channel"
	var/junction_icon = TRUE
	var/wet = FALSE
/obj/structure/aqueduct/proc/aqueduct_update_icon()
	return
/obj/structure/aqueduct/qanat
	icon_state = "qanat"
	junction_icon = FALSE
/obj/structure/aqueduct/qanat/aqueduct_update_icon()
	return

/obj/structure/table
	icon = 'icons/tables.dmi'
	icon_state = "table"
	layer = 2.8
	var/fixedsprite
	var/flipped = 0
	var/storey_fitting = 0
	proc/update_icon()

/obj/structure/table/wood
	icon_state = "wood"

/obj/structure/table/rack
	icon_state = "rack"
	fixedsprite = 1

/obj/structure/window
	icon = 'icons/tables.dmi'
	icon_state = "window"
